// A local mock of the Anthropic Messages API for scenario tests and npm run demo: free, with fixed results.
//
// - Default reply: `Received "<last user input>". This is turn N of our conversation.` (in Chinese with a Chinese
//   interface), where N is how many times the user spoke,
//   so N shows whether resuming brought back the history.
// - Scripts: `SCRIPT:<name> <argument>` in the user input replies step by step from the registered script. Step i is
//   given when there are i tool results;
//   `{{arg}}` in a step becomes the argument, `{{result}}` the last tool result, `{{denials}}` the refusal reasons
//   added by the gateway,
//   and `{{said64}}` the base64 of this turn's command (when its content is needed exactly).
//   Used to make the agent run a given Bash command.
// - Web search: a request with the web_search tool gets one search and one result.
// - The front desk (D-69): its prompt ends with <message>, <task_question> or <task_update>. When a person speaks, the
//   script `front-<name>` is used,
//   and `front-asked` and `front-ended` for notices; without a script for notices it answers NO_REPLY.
// - Triggers: [regex, script name] can be given to the constructor, and matching user input works like SCRIPT:<script
//   name> (used by npm run demo).
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync, inflateSync } from 'node:zlib';
import { say } from './demo-words.ts';

/** said: what it writes in the same message before the tool call. text with ms: written slowly in ten parts, to see streaming. fail: this request returns this HTTP status. */
export type Step =
  { tool: string; input: Record<string, unknown>; said?: string } | { text: string; ms?: number } | { fail: number };
type Answer = Exclude<Step, { fail: number }>;

export interface RecordedRequest {
  path: string;
  headers: IncomingMessage['headers'];
  /** The text of the latest tool result (scenarios use it to check what the agent saw in the sandbox). */
  lastToolResult?: string;
  /** All message content after the last tool call (JSON), including context added by hooks. */
  lastUserMessage?: string;
  script?: string;
  /** The raw body of the whole request, for checking whether something was sent to the model. */
  raw?: string;
}

interface Block {
  type: string;
  text?: string;
  content?: unknown;
}
interface Message {
  role: string;
  content: string | Block[];
}

/**
 * What this front desk turn is about: whose words, or which kind of task notice. None when it is not a front desk turn.
 */
function frontWords(text: string): { kind: 'message' | 'task_question' | 'task_update'; words: string } | undefined {
  const m = /<(message|task_question|task_update)[^>]*>\n([\s\S]*)\n<\/\1>\s*$/.exec(text);
  return m && text.includes('<tasks>') ? { kind: m[1] as 'message', words: m[2] as string } : undefined;
}
const NOTICES = { task_question: 'front-asked', task_update: 'front-ended', message: '' };

const userTexts = (msgs: Message[]) =>
  msgs
    .filter((m) => m.role === 'user')
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content
            .filter((b) => b.type === 'text' && (!b.text?.trimStart().startsWith('<') || frontWords(b.text)))
            .map((b) => b.text ?? '')
            .join('\n'),
    )
    .filter((t) => t.trim());

const toolResults = (msgs: Message[]) =>
  msgs
    .flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content : []))
    .filter((b) => b.type === 'tool_result');

const resultText = (b: Block): string =>
  typeof b.content === 'string'
    ? b.content
    : Array.isArray(b.content)
      ? (b.content as Block[]).map((c) => c.text ?? '').join('\n')
      : '';

const pieces = (text: string, size: number) =>
  text.length <= size
    ? [text]
    : Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

function events(step: Answer, n: number, used = 100): [string, unknown][] {
  const usage = { input_tokens: used, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const start = {
    type: 'message_start',
    message: {
      // Different for every message like the real service: Claude Code treats the same id as the same answer.
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      model: 'mock',
      content: [],
      stop_reason: null,
      usage,
    },
  };
  const size = 'ms' in step ? Math.ceil(step.text.length / 10) : Number.POSITIVE_INFINITY;
  const words = 'tool' in step ? step.said : step.text;
  const blocks = [
    ...(words === undefined
      ? []
      : [
          {
            block: { type: 'text', text: '' },
            deltas: pieces(words, size).map((text) => ({ type: 'text_delta', text })),
          },
        ]),
    ...('tool' in step
      ? [
          {
            block: { type: 'tool_use', id: `toolu_${n}_${Date.now()}`, name: step.tool, input: {} },
            deltas: [{ type: 'input_json_delta', partial_json: JSON.stringify(step.input) }],
          },
        ]
      : []),
  ];
  return [
    ['message_start', start],
    ...blocks.flatMap(({ block, deltas }, index): [string, unknown][] => [
      ['content_block_start', { type: 'content_block_start', index, content_block: block }],
      ...deltas.map((delta): [string, unknown] => [
        'content_block_delta',
        { type: 'content_block_delta', index, delta },
      ]),
      ['content_block_stop', { type: 'content_block_stop', index }],
    ]),
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool' in step ? 'tool_use' : 'end_turn' },
        usage: { output_tokens: 5 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
}

/** A streamed response in which the provider did a web search. */
function searched(): [string, unknown][] {
  const usage = { input_tokens: 100, output_tokens: 5, server_tool_use: { web_search_requests: 1 } };
  const found = [
    { type: 'web_search_result', title: '搜到的网页', url: 'https://example.com/a', encrypted_content: 'x' },
  ];
  const blocks = [
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {} },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: found },
  ];
  const evs = events({ text: '搜完了' }, 0);
  return [
    evs[0] as [string, unknown],
    ...blocks.flatMap((content_block, index): [string, unknown][] => [
      ['content_block_start', { type: 'content_block_start', index, content_block }],
      ['content_block_stop', { type: 'content_block_stop', index }],
    ]),
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }],
    ['message_stop', { type: 'message_stop' }],
  ];
}

/**
 * The colors of the two halves of the test image in the request (drawn by gateway/ping.ts, without compression
 * filters).
 */
function colorsIn(raw: string): string {
  const png = Buffer.from(/"data":"([^"]+)"/.exec(raw)?.[1] ?? '', 'base64');
  const at = png.indexOf('IDAT');
  const px = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const name = ([r = 0, g = 0, b = 0]: Uint8Array) =>
    r > 200 && g > 200 ? 'yellow' : r > 200 ? 'red' : g > 100 ? 'green' : b > 200 ? 'blue' : 'black';
  return `${name(px.subarray(1, 4))} ${name(px.subarray(382, 385))}`;
}

function planHeaders({ used, resets }: { used: number; resets: number }): Record<string, string> {
  const at = Math.round(resets / 1000);
  const all = {
    status: used >= 1 ? 'rejected' : 'allowed',
    reset: at,
    'representative-claim': 'five_hour',
    ...{ '5h-utilization': used, '5h-reset': at, '7d-utilization': 0.4, '7d-reset': at + 90_000 },
  };
  return Object.fromEntries(Object.entries(all).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, String(v)]));
}

/** How much of a plan's 5-hour quota is used, and when it resets. */
export interface MockPlan {
  used: number;
  resets: number;
}

export class MockModel {
  readonly requests: RecordedRequest[] = [];
  /** Requests refused because the quota ran out, recorded by the token they carried. */
  readonly refused: string[] = [];
  /** Accepts only this key; accepts anyone when not set. */
  key: string | undefined;
  /**
   * On receiving an image: name the colors of its two halves, accept but not look, or refuse the whole request (real
   * services do all three).
   */
  images: 'see' | 'ignore' | 'reject' = 'ignore';
  /** Which address lists which models, such as `/v1/models`. Unlisted addresses get a stock reply as before. */
  lists: Record<string, { id: string; display_name?: string }[]> = {};
  /** The list accepts only `Authorization` while questions accept both, like Volcengine Ark. */
  listsByBearer = false;
  /** The list is never shown, and questions work as usual. */
  listsRefused = false;
  /**
   * A subscription plan: how much of the 5-hour quota is used (0 to 1, refused at 1) and when it resets (ms), given in
   * response headers like the real service.
   */
  plan: MockPlan | undefined;
  /** Several accounts, each with its own, by the token in the request; unlisted ones use the one above. */
  plans: Record<string, MockPlan> = {};
  /** The number of input tokens reported each time, by which the agent decides when to compact. */
  used = 100;
  /** No model with this name: answers 404. */
  missing: string | undefined;
  readonly #scripts: Record<string, Step[]>;
  readonly #triggers: [RegExp, string][];
  #server: Server | undefined;

  constructor(scripts: Record<string, Step[]> = {}, triggers: [RegExp, string][] = []) {
    this.#scripts = scripts;
    this.#triggers = triggers;
  }

  /**
   * Starts and returns the address, such as http://127.0.0.1:43210. For scenarios that reach it directly from the
   * sandbox, use 0.0.0.0 (the reason is in src/gateway/relay.ts).
   */
  async start(port = 0): Promise<string> {
    this.#server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        let raw = Buffer.concat(chunks);
        if (req.headers['content-encoding'] === 'gzip') raw = gunzipSync(raw);
        this.#answer(req, raw.toString('utf8'), res);
      });
    });
    await new Promise<void>((resolve) => this.#server?.listen(port, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async stop() {
    this.#server?.closeAllConnections();
    await new Promise((resolve) => this.#server?.close(resolve));
  }

  #answer(req: IncomingMessage, raw: string, res: import('node:http').ServerResponse) {
    // Some providers put the compatible address under /anthropic.
    const path = (req.url ?? '').replace(/^\/anthropic(?=\/v1\/messages)/, '');
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const { 'x-api-key': plain, authorization } = req.headers;
    const given = req.method === 'GET' && this.listsByBearer ? authorization?.replace(/^Bearer /, '') : plain;
    const refused = req.method === 'GET' && this.listsRefused;
    if (refused || (this.key !== undefined && given !== this.key)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"error":{"message":"invalid x-api-key"}}');
    }
    if (req.method !== 'POST' || !path.startsWith('/v1/messages')) {
      this.requests.push({ path, headers: req.headers });
      const data = this.lists[path.split('?')[0] ?? ''];
      return json(data ? { data } : { ok: true });
    }
    if (path.startsWith('/v1/messages/count_tokens')) return json({ input_tokens: 100 });

    const body = JSON.parse(raw || '{}') as {
      model?: string;
      messages?: Message[];
      tools?: { type?: string }[];
      stream?: boolean;
    };
    if (this.missing !== undefined && body.model === this.missing) {
      res.writeHead(404, { 'content-type': 'application/json' });
      const error = { type: 'not_found_error', message: `model: ${body.model}` };
      return void res.end(JSON.stringify({ type: 'error', error }));
    }
    const plan = this.plans[authorization?.replace(/^Bearer /, '') ?? ''] ?? this.plan;
    if (plan) for (const [k, v] of Object.entries(planHeaders(plan))) res.setHeader(k, v);
    if (plan && plan.used >= 1) {
      this.refused.push(authorization?.replace(/^Bearer /, '') ?? '');
      res.writeHead(429, { 'content-type': 'application/json' });
      const error = { type: 'rate_limit_error', message: "This request would exceed your account's rate limit." };
      return void res.end(JSON.stringify({ type: 'error', error }));
    }
    const msgs = body.messages ?? [];
    const texts = userTexts(msgs);
    const last = texts.at(-1) ?? '';
    // Scripts go by the number of tool results in this turn, counted from the last thing a person said (after resuming,
    // the conversation has tool results of earlier turns).
    const turnStart = msgs.findLastIndex((x) => x.role === 'user' && userTexts([x]).length > 0);
    const results = toolResults(msgs.slice(Math.max(turnStart, 0)));
    // The context the brain adds may contain earlier commands; only this turn's counts.
    const front = frontWords(last);
    const said = front?.words ?? (last.split(/'s command: |<\/recent_chat>/).at(-1) as string);
    const trigger = this.#triggers.find(([re]) => re.test(said))?.[1];
    const notice = front && NOTICES[front.kind];
    const asked = /SCRIPT:([\w-]+)(?:\s+(\S+))?/.exec(said);
    const m = notice
      ? [notice, notice]
      : asked
        ? [asked[0], `${front ? 'front-' : ''}${asked[1]}`, asked[2]]
        : trigger
          ? [trigger, trigger]
          : null;
    const lastResult = results.at(-1);
    this.requests.push({
      path,
      headers: req.headers,
      script: m?.[1],
      raw,
      lastToolResult: lastResult ? resultText(lastResult) : undefined,
      lastUserMessage: JSON.stringify(msgs.slice(msgs.findLastIndex((x) => x.role === 'assistant') + 1)),
    });

    const picture = raw.includes('"type":"image"');
    let step: Step;
    if (picture && this.images === 'reject') {
      step = { fail: 400 };
    } else if (picture && this.images === 'see' && !body.tools?.length) {
      step = { text: colorsIn(raw) };
    } else if (!body.tools?.length) {
      step = { text: 'mock' }; // Side requests without tools, such as generating a title
    } else if (m?.[1] && this.#scripts[m[1]]) {
      const steps = this.#scripts[m[1]] as Step[];
      const after = JSON.stringify(msgs.slice(msgs.findLastIndex((x) => x.role === 'assistant') + 1));
      const denials = (JSON.parse(after) as Message[])
        .flatMap((x) =>
          typeof x.content === 'string'
            ? [x.content]
            : x.content.map((b) => (b.type === 'tool_result' ? resultText(b) : (b.text ?? ''))),
        )
        .flatMap((t) => t.split('\n'))
        .filter((l) => l.startsWith('- ') && /网关拒绝|Refused by the Team Harness gateway/.test(l))
        .join('\n');
      const fill = (v: unknown): unknown =>
        typeof v === 'string'
          ? v
              .replaceAll('{{arg}}', m[2] ?? '')
              .replaceAll('{{result}}', (lastResult ? resultText(lastResult) : '').trim())
              .replaceAll('{{said64}}', Buffer.from(said).toString('base64'))
              .replaceAll('{{denials}}', denials || say`（没有收到网关的说明）`)
          : Array.isArray(v)
            ? v.map(fill)
            : v && typeof v === 'object'
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
              : v;
      step = (fill(steps[results.length]) as Step | undefined) ?? { text: say`剧本 ${m[1]} 完成` };
    } else if (notice) {
      step = { text: 'NO_REPLY' };
    } else {
      step = { text: say`收到「${last.trim()}」。这是我们的第 ${texts.length} 轮对话。` };
    }

    if ('fail' in step) {
      res.writeHead(step.fail, { 'content-type': 'application/json' });
      const error = { type: 'invalid_request_error', message: `mock-raw-error ${step.fail}` };
      return void res.end(JSON.stringify({ type: 'error', error }));
    }
    const web = body.tools?.some((t) => t.type?.startsWith('web_search'));
    const evs = web ? searched() : events(step, results.length, this.used);
    if (!body.stream) {
      const content =
        'tool' in step
          ? [
              ...(step.said ? [{ type: 'text', text: step.said }] : []),
              { type: 'tool_use', id: `toolu_${results.length}`, name: step.tool, input: step.input },
            ]
          : [{ type: 'text', text: step.text }];
      return json({
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'mock',
        content,
        stop_reason: 'tool' in step ? 'tool_use' : 'end_turn',
        usage: { input_tokens: this.used, output_tokens: 5 },
      });
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const gap = 'ms' in step && step.ms ? step.ms / evs.length : 0;
    const write = async () => {
      for (const [name, data] of evs) {
        res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
        if (gap) await delay(gap);
      }
      res.end();
    };
    void write();
  }
}
