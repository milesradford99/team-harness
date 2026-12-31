// An extension loaded into the Pi process (inside the sandbox in sandbox mode). It can only use what Pi provides and
// what comes with Node, and imports no other files.
// - After every tool call, asks the service whether the gateway refused any requests and adds them to the result. This
//   goes through the dialog protocol of Pi's RPC; the other end is in pi.ts.
// - Registers the extra tools given by the service; calls to them ask the service in the same way (turn-tools.ts).
// - Turns requests to the model relay into ordinary proxy requests.
// - Only when looking at what it would send, registers a local model address (rehearsal.ts).
// - In direct mode, reduces the model's context window to the setting (D-106), without changing the machine's default
//   model and thinking effort.
import { request } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

/** An answer of the service that starts with this means failure (same as in pi.ts). */
const FAILED = 'team-harness:failed:';
/** Followed by a result with images, as JSON. */
const PICTURES = 'team-harness:pictures:';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Ui = { ui: { input(title: string): Promise<string | undefined> } };
interface Tool {
  name: string;
  description: string;
  parameters: object;
}
interface Model {
  contextWindow: number;
}
interface PiApi {
  registerTool(
    t: Tool & {
      label: string;
      execute(
        id: string,
        input: object,
        signal: unknown,
        update: unknown,
        ctx: Ui,
      ): Promise<{ content: Content[]; details: object }>;
    },
  ): void;
  on(
    event: 'tool_result',
    handler: (event: { content: Content[] }, ctx: Ui) => Promise<{ content: Content[] } | undefined>,
  ): void;
  on(event: 'session_start', handler: (event: unknown, ctx: { model: Model | undefined }) => Promise<void>): void;
  registerProvider(name: string, provider: object): void;
  setModel(model: Model): Promise<boolean>;
  getThinkingLevel(): string;
  setThinkingLevel(level: string): void;
}

/**
 * Plain requests from the sandbox to the model relay. Pi asks the proxy for a tunnel even for plain addresses; the
 * gateway cannot see inside a tunnel, so they would all be refused (INV-02). This passes the full address to the proxy
 * instead, so that the gateway decides on each request, just like those of Claude Code.
 */
function viaProxy(proxy: URL, url: string, init: RequestInit): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init.headers));
  const login = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  if (proxy.username) headers['proxy-authorization'] = `Basic ${Buffer.from(login).toString('base64')}`;
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  const req = request({
    host: proxy.hostname,
    port: proxy.port,
    path: url,
    method: init.method ?? 'GET',
    headers: { ...headers, host: new URL(url).host },
    ...(init.signal ? { signal: init.signal } : {}),
  });
  req.on('error', reject).on('response', (res) => {
    const got = Object.entries(res.headers).map(([k, v]): [string, string] => [k, String(v)]);
    const body = Readable.toWeb(res) as ReadableStream<Uint8Array>;
    resolve(new Response(body as BodyInit, { status: res.statusCode ?? 502, headers: got }));
  });
  req.end(init.body as string | undefined);
  return promise;
}

export default function teamHarness(pi: PiApi) {
  const { TEAM_HARNESS_MODEL_URL: relay, HTTP_PROXY: proxy } = process.env;
  if (relay && proxy) {
    const plain = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.startsWith(`${relay}/`) ? viaProxy(new URL(proxy), url, init ?? {}) : plain(input, init);
    };
  }
  const [provider, baseUrl] = JSON.parse(process.env.TEAM_HARNESS_REHEARSE ?? '[]') as string[];
  if (provider) {
    const model = { id: 'model', name: 'model', reasoning: false, input: ['text'], contextWindow: 200_000 };
    const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const models = [{ ...model, cost, maxTokens: 8192 }];
    pi.registerProvider(provider, { baseUrl, apiKey: 'placeholder-not-a-secret', api: 'anthropic-messages', models });
  }
  for (const t of JSON.parse(process.env.TEAM_HARNESS_TOOLS ?? '[]') as Tool[]) {
    pi.registerTool({
      ...t,
      label: t.name,
      async execute(_id, input, _signal, _update, ctx) {
        const text = await ctx.ui.input(`team-harness:tool:${JSON.stringify({ name: t.name, input })}`);
        // Pi only tells the model that the call failed if this throws.
        if (text === undefined) throw new Error('No result was received.');
        if (text.startsWith(FAILED)) throw new Error(text.slice(FAILED.length));
        if (!text.startsWith(PICTURES)) return { content: [{ type: 'text', text }], details: {} };
        const told = JSON.parse(text.slice(PICTURES.length));
        const images = told.images.map((i: { data: string; mimeType: string }) => ({ type: 'image', ...i }));
        return { content: [{ type: 'text', text: told.text }, ...images], details: {} };
      },
    });
  }
  const most = Number(process.env.TEAM_HARNESS_CONTEXT);
  pi.on('session_start', async (_event, { model }) => {
    if (!most || !model || model.contextWindow <= most) return;
    // When the model changes, Pi switches to the thinking effort set on the machine; put it back.
    const level = pi.getThinkingLevel();
    await pi.setModel({ ...model, contextWindow: most });
    pi.setThinkingLevel(level);
  });
  pi.on('tool_result', async (event, ctx) => {
    const text = await ctx.ui.input('team-harness:denials');
    return text ? { content: [...event.content, { type: 'text', text }] } : undefined;
  });
}
