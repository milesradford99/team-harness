// Mock Google: the endpoints Antigravity uses to sign in, look up the account and ask the model (as agy 1.6.4 was seen
// to send them), and the Gemini API used with an API key.
// Only translates between Gemini's format and the mock model's (mock-model.ts), whose script still decides what is
// said.
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { GOOGLE } from '../../src/gateway/index.ts';

/** These two authorization codes can sign in; all others are wrong. */
export const GOOD_CODE = 'good-code';
export const SECOND_CODE = 'second-code';
export const MODELS = { 'gemini-x-high': 'Gemini X (High)', 'gemini-y-low': 'Gemini Y (Low)' };

type Json = Record<string, unknown>;
interface Part {
  text?: string;
  functionCall?: { id?: string; name: string; args: Json };
  functionResponse?: { id?: string; response: Json };
}
interface Ask {
  contents?: { role: string; parts: Part[] }[];
  systemInstruction?: { parts: Part[] };
  tools?: { functionDeclarations?: { name: string; description: string }[] }[];
  generationConfig?: { thinkingConfig?: { thinkingLevel?: string } };
}

/** It wraps people's words in USER_REQUEST followed by the time; the mock model only understands people's words. */
const said = (text: string) => /<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(text)?.[1] ?? text;

/**
 * In a custom agent's instructions it turns a "# Title" section into <Title>…</Title>. Turn it back, to compare with
 * docs/prompts.
 */
const plain = (text: string) =>
  text.replace(/^<(\/?)(System Prompt|auto memory|[^<>/\n]*[\u4e00-\u9fff][^<>/\n]*)>$/gm, (_, end, title) =>
    end ? '' : `# ${title}`,
  );

function block({ text, functionCall: call, functionResponse: done }: Part): Json[] {
  if (call) return [{ type: 'tool_use', id: call.id, name: call.name, input: call.args }];
  if (done) {
    const { output, error } = done.response;
    return [{ type: 'tool_result', tool_use_id: done.id, content: String(output ?? error ?? '') }];
  }
  // A sentence it adds itself when resuming a session: background jobs have all stopped.
  if (!text || text.startsWith('The following is a <SYSTEM_MESSAGE>')) return [];
  return [{ type: 'text', text: said(text) }];
}

const translate = ({ contents = [], systemInstruction, tools = [], generationConfig: g }: Ask, model: string) => ({
  model,
  output_config: { effort: g?.thinkingConfig?.thinkingLevel },
  system: systemInstruction?.parts.map((p) => ({ type: 'text', text: plain(p.text ?? '') })),
  tools: tools.flatMap((t) => t.functionDeclarations ?? []),
  messages: contents.map((c) => ({
    // It writes tool results as if the model said them.
    role: c.role === 'user' || c.parts.some((p) => p.functionResponse) ? 'user' : 'assistant',
    content: c.parts.flatMap(block),
  })),
});

export class MockGoogle {
  /** Requests received, as `host path`; credential exchanges as `host grant_type`. */
  readonly seen: string[] = [];
  /** The sign-in was revoked on Google's side. */
  revoked = false;
  /** The account needs first-time browser verification before model calls succeed. */
  validationRequired = false;
  /** When above 0, the answer comes in parts split at empty lines, with this many milliseconds in between. */
  gap = 0;
  /** How much of the 5-hour quota is left; 0 means used up, and asking the model returns 429. */
  left = 0.41;
  /** When the 5-hour quota resets. */
  resets = new Date(Date.now() + 2 * 3600_000);
  url = '';
  #model = '';
  readonly #server = createServer(async (q, r) => {
    let body = '';
    for await (const d of q.setEncoding('utf8')) body += d;
    const [status, answer] = await this.#answer(q.url ?? '', q.headers, body);
    const stream = status === 200 && q.url?.includes('treamGenerateContent');
    r.writeHead(status, { 'content-type': stream ? 'text/event-stream' : 'application/json' });
    if (!stream) return void r.end(JSON.stringify(answer));
    for (const [i, a] of this.#pieces(answer).entries()) {
      if (i) await delay(this.gap);
      r.write(`data: ${JSON.stringify(a)}\r\n\r\n`);
    }
    r.end();
  });

  /** An answer given in several parts; only the last says it is complete. */
  #pieces(answer: Json): Json[] {
    const whole = JSON.stringify(answer);
    const text = /"text":("(?:[^"\\]|\\.)*")/.exec(whole)?.[1];
    if (!this.gap || !text) return [answer];
    const parts = (JSON.parse(text) as string).split(/(?<=\n\n)/);
    return parts.map((p, i) => {
      const one = whole.replace(text, () => JSON.stringify(p));
      return JSON.parse(i < parts.length - 1 ? one.replace('"finishReason":"STOP",', '') : one);
    });
  }

  async #answer(path: string, headers: IncomingHttpHeaders, body: string): Promise<[number, Json]> {
    const { host = '', authorization } = headers;
    const second = body.includes(`code=${SECOND_CODE}`) || !!authorization?.endsWith('-second');
    const email = second ? 'second@example.com' : 'bot@example.com';
    if (host.startsWith('oauth2.') && path.startsWith('/token')) {
      const form = new URLSearchParams(body);
      const code = form.get('code');
      this.seen.push(`${host} ${form.get('grant_type')}`);
      if (this.revoked || (code !== null && ![GOOD_CODE, SECOND_CODE].includes(code))) {
        return [400, { error: 'invalid_grant', error_description: 'Malformed auth code.' }];
      }
      const id = `e30.${Buffer.from(JSON.stringify({ email, sub: '1' })).toString('base64url')}.x`;
      const token = { access_token: `ya29.mock${second ? '-second' : ''}`, refresh_token: '1//mock', id_token: id };
      return [200, { ...token, expires_in: 3599, token_type: 'Bearer', scope: 'openid email' }];
    }
    this.seen.push(`${host} ${path.split('?')[0]}`);
    if (this.revoked) {
      return [401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid Credentials' } }];
    }
    if (path.includes('retrieveUserQuotaSummary')) return [200, this.#quota()];
    if (path.includes('enerateContent') && this.validationRequired) return [403, this.#needVerify()];
    if (path.includes('enerateContent') && this.left === 0) return [429, this.#spent()];
    if (path.includes('enerateContent')) return this.#generate(path, headers, JSON.parse(body));
    if (path.includes('countTokens')) return [200, { totalTokens: 100 }];
    return [path.includes('listExperiments') ? 500 : 200, this.#account(path, email)];
  }

  /** The shape comes from the definitions inside agy 1.6.4: grouped by model, each with a 5-hour and a weekly quota. */
  #quota(): Json {
    const week = new Date(this.resets.getTime() + 78 * 3600_000).toISOString();
    const weekly = { displayName: 'Weekly Limit Remaining', window: 'weekly', resetTime: week };
    const hours = { displayName: 'Five Hour Limit Remaining', window: '5h', resetTime: this.resets.toISOString() };
    const gemini = [
      { bucketId: 'gemini-weekly', ...weekly, remainingFraction: 0.62 },
      { bucketId: 'gemini-5h', ...hours, remainingFraction: this.left },
    ];
    const others = [{ bucketId: '3p-weekly', ...weekly, remainingFraction: 1 }];
    return {
      groups: [
        { displayName: 'Gemini Models', buckets: gemini },
        { displayName: 'Claude and GPT models', buckets: others },
      ],
    };
  }

  #needVerify(): Json {
    const metadata = { validation_url: 'https://accounts.google.com/signin/continue?sarp=1&mock=verify' };
    const details = [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'VALIDATION_REQUIRED', metadata }];
    return { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Verify your account to continue.', details } };
  }

  #spent(): Json {
    const seconds = Math.max(1, Math.round((this.resets.getTime() - Date.now()) / 1000));
    const metadata = { quotaResetDelay: `${seconds}s`, quotaResetTimeStamp: this.resets.toISOString() };
    const type = 'type.googleapis.com/google.rpc';
    const details = [
      { '@type': `${type}.ErrorInfo`, reason: 'QUOTA_EXHAUSTED', domain: 'cloudcode-pa.googleapis.com', metadata },
      { '@type': `${type}.RetryInfo`, retryDelay: `${seconds}s` },
    ];
    const message = 'You have exhausted your capacity on this model.';
    return { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message, details } };
  }

  #account(path: string, email: string): Json {
    const tier = { id: 'g1-pro-tier', name: 'Google AI Pro' };
    if (path.includes('userinfo')) return { id: '1', email, verified_email: true };
    if (path.includes('loadCodeAssist')) {
      return { currentTier: tier, paidTier: tier, allowedTiers: [tier], cloudaicompanionProject: 'mock-project' };
    }
    if (!path.includes('fetchAvailableModels')) return {};
    const ids = Object.keys(MODELS);
    const about = {
      ...{ supportsThinking: true, maxTokens: 1_048_576, maxOutputTokens: 65_535 },
      ...{ apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', modelProvider: 'MODEL_PROVIDER_GOOGLE' },
      ...{ quotaInfo: { remainingFraction: 1 }, recommended: true },
    };
    const models = Object.entries(MODELS).map(([id, displayName], i) => [
      id,
      { ...about, displayName, model: `MODEL_PLACEHOLDER_M${8 - i}` },
    ]);
    return {
      models: Object.fromEntries(models),
      defaultAgentModelId: ids[0],
      agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ids }] }],
    };
  }

  /** Requests after signing in have one more layer with the model inside; with an API key it is in the address. */
  async #generate(path: string, headers: IncomingHttpHeaders, whole: Ask & { model?: string; request?: Ask }) {
    const { request } = whole;
    const model = whole.model ?? /models\/([^:]+):/.exec(path)?.[1] ?? '';
    const { authorization = '', 'x-goog-api-key': key = '' } = headers;
    const r = await fetch(`${this.#model}/v1/messages`, {
      method: 'POST',
      headers: { authorization, 'x-goog-api-key': String(key) },
      body: JSON.stringify(translate(request ?? whole, model)),
    });
    const said = (await r.json()) as {
      content?: Json[];
      usage?: { input_tokens: number };
      error?: { message: string };
    };
    if (!r.ok) {
      return [r.status, { error: { code: r.status, status: 'FAILED', message: said.error?.message } }] as [
        number,
        Json,
      ];
    }
    const parts = (said.content ?? []).map((b) =>
      b.type === 'tool_use' ? { functionCall: { name: b.name, args: b.input } } : { text: b.text },
    );
    const input = (said.usage?.input_tokens ?? 100) + 30;
    const count = { cachedContentTokenCount: 30, candidatesTokenCount: 5 };
    const usage = { promptTokenCount: input, ...count, totalTokenCount: input + 5 };
    const answer = {
      candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
      ...{ usageMetadata: usage, modelVersion: model },
    };
    return [200, request ? { response: answer } : answer] as [number, Json];
  }

  /** modelUrl is the address of the mock model. */
  async start(modelUrl: string): Promise<string> {
    this.#model = modelUrl;
    this.#server.listen(0, '127.0.0.1');
    await once(this.#server, 'listening');
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this.url;
  }

  /** For MockLine: all these hosts are answered here. */
  hosts = (): Record<string, string> => Object.fromEntries(GOOGLE.map((h) => [h, this.url]));

  stop() {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
