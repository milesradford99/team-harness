// The model relay: Claude Code's model requests in the sandbox come here through the gateway; the relay adds the real
// key, passes the body and the streamed response through unchanged,
// and records the usage found in the response (INV-01, INV-05, INV-11).
//
// The relay only trusts the gateway: when letting a model request pass, the gateway removes the client's own
// `x-th-relay` header and adds a one-time tag,
// which stands for the session, turn and requester. The relay takes the attribution from the tag, which is void after
// one use; without a valid tag the answer is always 403.
// So the sandbox cannot forge a session, and other processes on this machine cannot use the key by connecting to the
// relay directly (INV-07).
//
// The relay only listens on this machine (127.0.0.1). The address given to the sandbox is written 0.0.0.0: the proxy
// connecting to it reaches this machine;
// localhost and 127.0.0.1 do not work, because they are in the NO_PROXY srt sets for the sandbox and requests would
// bypass the proxy (executor.md).
// The tag travels between gateway and relay over plain HTTP on the loopback and never leaves this machine; the gateway
// still adds no real credential to any plain request.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { tr } from '../lang/index.ts';
import { LineError } from './line.ts';
import { plainSend, type Send } from './line-send.ts';
import { type UsageLedger, UsageParser } from './usage.ts';

export const RELAY_HEADER = 'x-th-relay';
/**
 * How soon a tag must be used. srt forwards the request as soon as the gateway allows it, normally within milliseconds.
 */
const TAG_TTL_MS = 2 * 60 * 1000;
/**
 * The size limit of a model request: the largest seen in long sessions was 2.7 MB (docs/evidence.md),
 * so this leaves plenty of room.
 */
const MAX_BODY = 32 * 1024 * 1024;

/** How the relay sends the key upstream: Anthropic uses `x-api-key`, Volcano Ark accepts both (D-13). */
export type ModelAuth = 'x-api-key' | 'bearer';

interface Attribution {
  sessionKey: string;
  turnId: number;
  commander: string;
  /** Which bot's session, not set for the first (D-88). */
  bot?: string | undefined;
}

/** Where a model service is and which key it uses. */
export interface ModelSource {
  /**
   * The address of the upstream model service, possibly with a path prefix, such as
   * `https://ark.cn-beijing.volces.com/api/plan`.
   */
  upstream: string;
  /**
   * The real key, fetched every time so that changing it needs no restart; with undefined no authorization header is
   * added (a local mock model).
   */
  key: () => string | undefined;
  auth?: ModelAuth;
  /**
   * When this bot uses the network line: how to send, and whether it can be used now (D-77, D-89, INV-16). Without it,
   * requests are sent directly.
   */
  line?: { send: Send; ready(): Promise<void> } | undefined;
}

export interface RelayOptions {
  ledger: UsageLedger;
  /**
   * The model service of each bot (D-88); without an id it is the first. If there is none the request is refused, never
   * falling back to another bot's (INV-19).
   */
  source: (bot: string | undefined) => ModelSource | undefined;
  /** 0 by default (a random port). */
  port?: number;
}

export interface ModelRelay {
  /** The model address inside the sandbox, such as `http://0.0.0.0:41234`. */
  readonly url: string;
  /** `0.0.0.0:port`, for the egress rules. */
  readonly host: string;
  /**
   * Called by the gateway when it allows a model request: issues a one-time tag. web: whether this group may let the
   * model provider go online.
   */
  tag(a: Attribution & { web: boolean }): string;
  close(): Promise<void>;
}

/** Headers not passed upstream: hop-by-hop headers, authorization headers and our own tag. */
const DROP_REQUEST = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'content-length',
  'expect',
  'upgrade',
  'te',
  'trailer',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'cookie',
  RELAY_HEADER,
]);
/**
 * Response headers not returned to the sandbox. fetch has already unpacked the body, so length and encoding no longer
 * match.
 */
const DROP_RESPONSE = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding']);

export async function startModelRelay(o: RelayOptions): Promise<ModelRelay> {
  const tags: Tags = new Map();
  const server = createServer((req, res) => {
    void handle(o, tags, req, res).catch((e: Error) => {
      // Problems of the line were already retried; 403 makes the agent stop at once and give the reason instead of
      // retrying again and again.
      if (e instanceof LineError) return fail(res, 403, e.message);
      fail(res, 502, tr`Internal error of the model relay: ${e.message}`);
    });
  });
  server.listen(o.port ?? 0, '127.0.0.1');
  // Failing to listen throws instead of waiting forever.
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://0.0.0.0:${port}`,
    host: `0.0.0.0:${port}`,
    tag(a) {
      const now = Date.now();
      for (const [k, v] of tags) if (v.exp < now) tags.delete(k);
      const t = randomBytes(18).toString('base64url');
      tags.set(t, { ...a, exp: now + TAG_TTL_MS });
      return t;
    },
    close: () => close(server),
  };
}

type Tags = Map<string, Attribution & { web: boolean; exp: number }>;

/** Takes the attribution by tag, which is void after one use. */
function redeem(tags: Tags, req: IncomingMessage) {
  const tag = String(req.headers[RELAY_HEADER] ?? '');
  const who = tags.get(tag);
  tags.delete(tag);
  return who && who.exp >= Date.now() ? who : undefined;
}

/**
 * If the line broke before reaching the model service, it is safe to start over: a VPN often switches nodes within
 * seconds.
 */
const AGAIN_MS = [1000, 3000, 6000];

function sendOn({ line }: ModelSource): Send {
  if (!line) return plainSend;
  const tried = async (n: number, ...a: Parameters<Send>): ReturnType<Send> => {
    try {
      return await line.send(...a);
    } catch (e) {
      const wait = AGAIN_MS[n];
      if (!(e instanceof LineError) || !wait || a[1]?.signal?.aborted) throw e;
      await delay(wait);
      return tried(n + 1, ...a);
    }
  };
  return (...a) => tried(0, ...a);
}

async function handle(o: RelayOptions, tags: Tags, req: IncomingMessage, res: ServerResponse) {
  const who = redeem(tags, req);
  if (!who) {
    req.resume();
    return fail(res, 403, tr`The model relay only accepts requests that came through the Team Harness gateway`);
  }
  const source = o.source(who.bot);
  if (!source) {
    req.resume();
    return fail(res, 403, tr`This bot was deleted or paused`);
  }
  const path = req.url ?? '/';
  if (!path.startsWith('/v1/')) return fail(res, 404, tr`The model relay only forwards APIs under /v1/: ${path}`);
  const body = await readBody(req);
  if (!body) return fail(res, 413, tr`The request body is larger than ${MAX_BODY} bytes`);
  const asked = parseBody(body, String(req.headers['content-encoding'] ?? ''));
  // Model requests can also be put together in the sandbox without Claude Code, so turning off its WebSearch is not
  // enough; this blocks it again.
  if (!who.web && usesWeb(body, asked)) return fail(res, 403, NO_WEB);
  // Stops when the exit is wrong.
  const stopped = await source.line?.ready().then(
    () => undefined,
    (e: Error) => e.message,
  );
  if (stopped) return fail(res, 403, stopped);
  const started = performance.now();
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const upstream = await sendOn(source)(`${source.upstream.replace(/\/+$/, '')}${path}`, {
    method: req.method ?? 'GET',
    headers: upstreamHeaders(source, req),
    body,
    signal: ac.signal,
  });
  const ttfbMs = performance.now() - started;
  const headers = [...upstream.headers].filter(([k]) => !DROP_RESPONSE.has(k));
  res.writeHead(upstream.status, Object.fromEntries(headers));
  const parser = new UsageParser(upstream.headers.get('content-type') ?? '');
  const decoder = new TextDecoder();
  try {
    for await (const chunk of upstream.body ?? []) {
      parser.push(decoder.decode(chunk, { stream: true }));
      res.write(chunk);
    }
  } finally {
    res.end();
    parser.end();
    if (isAsk(req, path)) {
      o.ledger.record({
        ...who,
        agentId: String(req.headers['x-claude-code-agent-id'] ?? ''),
        model: typeof asked?.model === 'string' ? asked.model : '',
        servedModel: parser.servedModel,
        path: path.split('?')[0] ?? path,
        status: upstream.status,
        ...parser.tokens,
        searches: parser.searches,
        ttfbMs,
        ms: performance.now() - started,
      });
    }
  }
}

/** Requests that produce an answer and whose usage must be recorded. */
const isAsk = (req: IncomingMessage, path: string) =>
  req.method === 'POST' && path.startsWith('/v1/messages') && !path.startsWith('/v1/messages/count_tokens');

/** Which header the key goes into. */
export const modelAuthHeader = (auth: ModelAuth | undefined, key: string): [string, string] =>
  auth === 'bearer' ? ['authorization', `Bearer ${key}`] : ['x-api-key', key];

/**
 * Passes the client's headers on unchanged (including Claude Code's identification and the anthropic-* headers),
 * replacing only the authorization.
 */
function upstreamHeaders(o: ModelSource, req: IncomingMessage): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || DROP_REQUEST.has(k) || k.startsWith('x-th-')) continue;
    h.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  // The usage has to be read from the SSE, so the upstream must not compress; fetch would also unpack a compressed
  // response by itself.
  h.set('accept-encoding', 'identity');
  const key = o.key();
  if (key) h.set(...modelAuthHeader(o.auth, key));
  return h;
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > MAX_BODY) return undefined;
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts);
}

type AskBody = { model?: unknown; tools?: unknown; mcp_servers?: unknown };

function parseBody(body: Buffer, encoding: string): AskBody | undefined {
  try {
    const raw = encoding === 'gzip' ? gunzipSync(body) : body;
    return JSON.parse(raw.toString('utf8')) as AskBody;
  } catch {
    return undefined;
  }
}

const NO_WEB = tr`This group can read sensitive repositories, so web search and web access offered by the model provider cannot be used`;

/**
 * Whether the request has tools that let the provider go online: web search, opening pages, connecting to other MCP
 * services. A body that cannot be understood counts as having them.
 */
function usesWeb(raw: Buffer, b: AskBody | undefined): boolean {
  if (!raw.length) return false;
  if (!b || b.mcp_servers !== undefined) return true;
  const types = (Array.isArray(b.tools) ? b.tools : []).map((t: { type?: unknown } | null) => String(t?.type ?? ''));
  return types.some((t) => /^(?:web_|mcp)/.test(t));
}

/** Errors are returned in Anthropic's format, so that Claude Code can show the reason. */
function fail(res: ServerResponse, status: number, message: string) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: `team-harness ${message}` } }));
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}
