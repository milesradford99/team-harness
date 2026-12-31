// Sends one HTTP request over a connection, used like fetch (D-77). Connections are kept for later requests, saving the
// handshake.
import http, { type IncomingMessage, type RequestOptions } from 'node:http';
import https from 'node:https';
import { connect, isIP, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Dial, Line } from './line.ts';

export interface SendOptions {
  method?: string;
  headers?: Headers;
  body?: Uint8Array;
  signal?: AbortSignal;
}
/** Sends a request. Without a line this is fetch; redirects are never followed. */
export type Send = (url: string, o?: SendOptions) => Promise<Response>;

export const plainSend: Send = (url, { body, ...o } = {}) =>
  fetch(url, { ...o, ...(body?.length ? { body: new Uint8Array(body) } : {}), redirect: 'manual' });

type Created = (e: Error | null, s?: Socket) => void;

/** dial provides every new connection; for https, TLS with the target runs inside it. */
function agentsOver(dial: Dial) {
  const open = (secure: boolean) => (o: RequestOptions, done: Created) => {
    const host = String(o.host).replace(/^\[|\]$/g, '');
    dial(host, Number(o.port)).then(
      (socket) => {
        if (!secure) return done(null, socket);
        done(null, tlsConnect({ socket, ALPNProtocols: ['http/1.1'], ...(isIP(host) ? {} : { servername: host }) }));
      },
      (e) => done(e),
    );
  };
  const [plain, secure] = [new http.Agent({ keepAlive: true }), new https.Agent({ keepAlive: true })];
  // Node allows createConnection to give the connection through a callback, which the types leave out.
  Object.assign(plain, { createConnection: open(false) });
  Object.assign(secure, { createConnection: open(true) });
  return { plain, secure };
}

function ask(o: RequestOptions, body: Uint8Array | undefined, secure: boolean): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(o, resolve);
    req.on('error', (e: NodeJS.ErrnoException) => {
      // The request did not arrive, so send it again over a new connection: either the kept connection was just closed
      // by the other side, or the new one had not been given to the request yet (no req.socket)
      // and Node closed it because the reply to the handshake had already arrived.
      if ((req.reusedSocket || !req.socket) && e.code === 'ECONNRESET' && !o.signal?.aborted)
        return ask(o, body, secure).then(resolve, reject);
      reject(e);
    });
    req.end(body);
  });
}

export interface Sender {
  /** Returns Node's response, with headers and body exactly as sent by the other side. */
  raw(url: string, o?: Omit<SendOptions, 'headers'> & { headers?: http.OutgoingHttpHeaders }): Promise<IncomingMessage>;
  send: Send;
  close(): void;
}

/** All requests go over connections provided by dial. */
export function sender(dial: Dial): Sender {
  const agents = agentsOver(dial);
  const raw: Sender['raw'] = (url, { method = 'GET', headers = {}, body, signal } = {}) => {
    const u = new URL(url);
    const secure = u.protocol === 'https:';
    const at = { host: u.hostname, port: u.port || (secure ? 443 : 80), path: u.pathname + u.search };
    const size = body?.length || method !== 'GET' ? { 'content-length': body?.length ?? 0 } : {};
    const agent = secure ? agents.secure : agents.plain;
    return ask(
      { ...at, method, headers: { ...headers, host: u.host, ...size }, agent, ...(signal ? { signal } : {}) },
      body,
      secure,
    );
  };
  return {
    raw,
    send: async (url, { headers, ...o } = {}) =>
      toResponse(await raw(url, { ...o, headers: Object.fromEntries(headers ?? []) })),
    close() {
      agents.plain.destroy();
      agents.secure.destroy();
    },
  };
}

const UNPACK: Record<string, () => NodeJS.ReadWriteStream> = {
  gzip: createGunzip,
  br: createBrotliDecompress,
  deflate: createInflate,
};

/** Like fetch: compressed content is already unpacked. */
export function toResponse(m: IncomingMessage): Response {
  const headers = new Headers();
  for (let i = 0; i < m.rawHeaders.length; i += 2) headers.append(m.rawHeaders[i] ?? '', m.rawHeaders[i + 1] ?? '');
  const status = m.statusCode ?? 502;
  if ([204, 205, 304].includes(status)) {
    m.resume();
    return new Response(null, { status, headers });
  }
  const unpack = UNPACK[String(m.headers['content-encoding'] ?? '')]?.();
  if (unpack) m.on('error', (e) => (unpack as unknown as Readable).destroy(e));
  const body = unpack ? (m.pipe(unpack) as unknown as Readable) : m;
  return new Response(Readable.toWeb(body) as ReadableStream, { status, headers });
}

/** Connects to a local socket whatever the host: the process without network is at the other end (line-process.ts). */
export const throughSocket =
  (path: string): Dial =>
  async () =>
    connect(path);

/** Given to the process without network by the service (line-child.ts). */
export interface ChildSetup {
  line: Line;
  /** The socket that receives requests. */
  inbox: string;
  /** The socket that leads to the VPN proxy. */
  outbox: string;
}
/** Whom the request is for is written in this header. */
export const TO = 'x-th-to';
/** Present in the response if the request was not sent; the value says whether the line is to blame. */
export const FAILED = 'x-th-failed';
