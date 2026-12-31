// The junction in direct mode: all requests of the agent come here first. The provider's domains use the line (D-77),
// connected systems get the team's credential (D-86), and the rest goes out the way the machine normally does.
// Only looks at the host to connect to and decrypts nothing; connected systems are handed to swapper.ts of the
// executor. Listens on this machine only and needs a password; each turn has its own user name, which shows whose model
// requests came by.
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, request, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { EgressRequest, EgressVerdict } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Dial } from './line.ts';
import { otherWay } from './other-way.ts';
import { isStats, within } from './providers.ts';

export interface ByLine {
  /** How to connect out through the line. */
  dial: Dial;
  /** Whether the line can be used now; throws the reason if not. */
  ready: () => Promise<void>;
  /** The other side answered through the line. */
  heard?: () => void;
  /** Domains that use the line; all means every one. */
  domains: string[] | 'all';
}

/** The half that swaps credentials (swapper.ts of the executor): it needs srt to open TLS, so brain plugs it in. */
export interface Swapper {
  has(host: string, port: number): boolean;
  judge(who: string, q: Pick<EgressRequest, 'method' | 'url' | 'headers'>): Promise<EgressVerdict>;
  /**
   * Takes over a tunnel; requests with swapped credentials go out through back. If there is no HTTPS inside it does
   * nothing and returns what was read so far.
   */
  tunnel(
    who: string,
    c: Socket,
    head: Buffer,
    to: { host: string; port: number },
    back: URL,
  ): Promise<Buffer | undefined>;
  /** What requests with swapped credentials use to go out. */
  readonly secret: string;
}

export interface SplitterOptions {
  /** Only when the network line is on. */
  line?: ByLine | undefined;
  /** Connected systems; not given for those opened temporarily by the web page and the checks. */
  team?: Swapper | undefined;
  /** The machine's original proxy settings for this host. */
  env: (host: string) => NodeJS.ProcessEnv;
}

export interface Splitter {
  /** The proxy address for the agent. who is the turn, letters and digits only. */
  url(who: string): string;
  /** Whether a model request of this turn came by; forgotten once asked. */
  used(who: string): boolean;
  /**
   * Why the line failed the latest model request of this turn; undefined if one was answered since. Agents often take
   * this for a login that no longer works.
   */
  trouble(who: string): Error | undefined;
  /** The turn is over; forgets what was noted about it. */
  done(who: string): void;
  /** The latest hosts that did not use the line, newest first. */
  direct(): string[];
  close(): void;
}

const MAX_HOSTS = 100;
const BACK = '';
const OPENED = 'HTTP/1.1 200 Connection established\r\n\r\n';

/** `host:port`, with brackets for IPv6. */
function target(text: string): { host: string; port: number } | undefined {
  const m = /^\[([\da-f:]+)\]:(\d+)$|^([^:\s]+):(\d+)$/i.exec(text);
  const host = (m?.[1] ?? m?.[3])?.toLowerCase().replace(/\.$/, '');
  return host ? { host, port: Number(m?.[2] ?? m?.[4]) } : undefined;
}

const plainHeaders = (h: IncomingHttpHeaders) =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : (v ?? '')]));

function edited(h: IncomingHttpHeaders, v: Extract<EgressVerdict, { action: 'allow' }>): IncomingHttpHeaders {
  const gone = new Set((v.removeHeaders ?? []).map((k) => k.toLowerCase()));
  return {
    ...Object.fromEntries(Object.entries(h).filter(([k]) => !gone.has(k))),
    ...Object.fromEntries(v.setHeaders ?? []),
  };
}

class SplitterImpl implements Splitter {
  readonly #o: SplitterOptions;
  readonly #password = randomBytes(18).toString('base64url');
  readonly #server = createServer((q, r) => void this.#plain(q, r));
  readonly #seen = new Set<string>();
  readonly #trouble = new Map<string, Error>();
  readonly #direct = new Map<string, number>();
  readonly #open = new Set<Socket>();

  constructor(o: SplitterOptions) {
    this.#o = o;
    this.#server.on('connect', (q, c: Socket, head) => void this.#tunnel(q, c, head));
    this.#server.on('clientError', (_, c) => c.destroy());
  }

  async listen() {
    this.#server.listen(0, '127.0.0.1');
    await once(this.#server, 'listening');
    return this;
  }

  url = (who: string) => `http://${who}:${this.#password}@127.0.0.1:${(this.#server.address() as AddressInfo).port}`;

  used = (who: string) => this.#seen.delete(who);

  trouble = (who: string) => this.#trouble.get(who);

  done(who: string) {
    this.#seen.delete(who);
    this.#trouble.delete(who);
  }

  direct = () => [...this.#direct.keys()].reverse();

  close() {
    this.#server.close();
    this.#server.closeAllConnections();
    for (const s of this.#open) s.destroy();
  }

  /**
   * Returns which turn it is if the password is right; BACK for requests going out from here after swapping
   * credentials.
   */
  #who(q: IncomingMessage): string | undefined {
    const auth = q.headers['proxy-authorization'] ?? '';
    if (this.#o.team && auth === `Bearer ${this.#o.team.secret}`) return BACK;
    const [, code = ''] = /^Basic (\S+)$/i.exec(auth) ?? [];
    const [who = '', password] = Buffer.from(code, 'base64').toString().split(':');
    return password === this.#password ? who : undefined;
  }

  /** Line or normal way; returns how to connect. */
  async #route(who: string, host: string): Promise<Dial | undefined> {
    const { line } = this.#o;
    if (!line || (line.domains !== 'all' && !within(line.domains, host))) {
      this.#direct.delete(host);
      this.#direct.set(host, Date.now());
      for (const old of this.#direct.keys()) if (this.#direct.size > MAX_HOSTS) this.#direct.delete(old);
      return undefined;
    }
    if (!isStats(host)) this.#seen.add(who);
    const failed = (e: Error) => {
      if (!isStats(host)) this.#trouble.set(who, e);
      throw e;
    };
    await line.ready().catch(failed);
    return (...to) => line.dial(...to).catch(failed);
  }

  /** The other side answered. A proxy accepting the connection proves nothing yet: some do before connecting. */
  #heard(who: string) {
    this.#trouble.delete(who);
    this.#o.line?.heard?.();
  }

  async #tunnel(q: IncomingMessage, c: Socket, head: Buffer) {
    this.#open.add(c);
    c.on('error', () => {}).on('close', () => this.#open.delete(c));
    const refuse = (status: string, why = '') =>
      c.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${why}`);
    const who = this.#who(q);
    if (who === undefined) return refuse('407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="th"');
    const to = target(q.url ?? '');
    if (!to) return refuse('400 Bad Request');
    try {
      const line = await this.#route(who, to.host);
      if (!line && who !== BACK && this.#o.team?.has(to.host, to.port)) {
        c.write(OPENED);
        const at = new URL(this.url(BACK));
        const rest = await this.#o.team.tunnel(who, c, head, to, new URL(at.origin));
        if (!rest) return;
        // No HTTPS inside: connects it through unchanged.
        return this.#join(
          c,
          await otherWay(this.#o.env(to.host), 'https', to.host, to.port).dial(to.host, to.port),
          rest,
        );
      }
      const dial = line ?? otherWay(this.#o.env(to.host), 'https', to.host, to.port).dial;
      const up = await dial(to.host, to.port);
      if (!c.destroyed) c.write(OPENED);
      if (line) up.once('data', () => this.#heard(who));
      this.#join(c, up, head);
    } catch (e) {
      refuse('502 Bad Gateway', (e as Error).message);
    }
  }

  #join(c: Socket, up: Socket, head: Buffer) {
    up.on('error', () => {}).on('close', () => c.destroy());
    c.on('close', () => up.destroy());
    if (c.destroyed) return void up.destroy();
    c.setNoDelay(true);
    up.write(head);
    c.pipe(up).pipe(c);
  }

  /** Plain http:// requests. */
  async #plain(q: IncomingMessage, r: ServerResponse) {
    const fail = (status: number, why: string, more = {}) => {
      q.resume();
      if (r.headersSent) return r.destroy();
      r.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...more }).end(why);
    };
    const who = this.#who(q);
    if (who === undefined) return fail(407, '', { 'proxy-authenticate': 'Basic realm="th"' });
    if (!URL.canParse(q.url ?? '') || !q.url?.startsWith('http://'))
      return fail(400, tr`Only http addresses are supported`);
    const u = new URL(q.url);
    const { hostname, port } = u;
    let { 'proxy-authorization': _, 'proxy-connection': __, ...headers } = q.headers;
    try {
      const line = await this.#route(who, hostname);
      if (!line && this.#o.team?.has(hostname, Number(port || 80))) {
        const v = await this.#o.team.judge(who, {
          method: q.method ?? 'GET',
          url: q.url,
          headers: plainHeaders(headers),
        });
        if (v.action === 'deny') return fail(v.status ?? 403, v.reason);
        headers = edited(headers, v);
      }
      const rest = otherWay(this.#o.env(hostname), 'http', hostname, Number(port || 80));
      const whole = !line && rest.whole;
      const socket = await (whole
        ? whole.open()
        : (line ?? rest.dial)(hostname.replace(/^\[|\]$/g, ''), Number(port || 80)));
      const up = request(
        {
          createConnection: () => socket,
          method: q.method,
          path: whole ? q.url : u.pathname + u.search,
          headers: { ...headers, ...(whole ? whole.headers : {}), connection: 'close' },
        },
        (m) => {
          if (line) this.#heard(who);
          r.writeHead(m.statusCode ?? 502, m.rawHeaders);
          m.on('error', () => r.destroy()).pipe(r);
        },
      );
      up.on('error', (e) => fail(502, e.message));
      r.on('close', () => up.destroy());
      q.pipe(up);
    } catch (e) {
      fail(502, (e as Error).message);
    }
  }
}

export const startSplitter = (o: SplitterOptions): Promise<Splitter> => new SplitterImpl(o).listen();
