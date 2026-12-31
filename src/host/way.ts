// The way out for everything in the virtual machine that uses a proxy (D-122): a proxy of our own, always at the same
// address, that looks at the settings of this computer for every new connection. So switching the proxy of the computer
// changes nothing inside. Connections that took the old way are ended, because they often stay open without anything
// getting through, and then whoever uses them waits for minutes. Only programs of this computer and the virtual machine
// reach it.
import { createSocket } from 'node:dgram';
import { lookup as dnsLookup } from 'node:dns';
import { createServer, type IncomingMessage, request, type ServerResponse } from 'node:http';
import { BlockList, connect, isIP, type LookupFunction, type Socket } from 'node:net';
import { type Duplex, pipeline } from 'node:stream';
import { tr } from '../lang/index.ts';
import { network } from './network.ts';

/** Only tests set the variable. vm.yaml lets the service reach this port. */
export const PROXY_PORT = Number(process.env.TH_HOST_PROXY_PORT ?? 17786);
const CONNECT_MS = 30_000;
/** Asking the system starts a program, which is too much for every connection of a page. */
const FRESH_MS = 1000;

/** This computer itself; the firewall in the virtual machine does the same for connections without a proxy (INV-20). */
export function isOwn(address: string, own = network().all): boolean {
  const list = new BlockList();
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addSubnet('0.0.0.0', 8, 'ipv4');
  for (const a of ['::', '::1']) list.addAddress(a, 'ipv6');
  list.addSubnet('fe80::', 10, 'ipv6');
  for (const a of own) list.addAddress(a, a.includes(':') ? 'ipv6' : 'ipv4');
  return list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/** The ports of the proxies in the settings that run on this computer. */
export const localPorts = (env: Record<string, string>): number[] => {
  const ports = Object.values(env).flatMap((value) => {
    const { hostname, port } = URL.parse(value) ?? {};
    const own = hostname && /^(localhost|127\..*|\[::1\])$/.test(hostname);
    return own ? [Number(port || 80)] : [];
  });
  return [...new Set(ports)];
};

/**
 * The address this computer goes out from now, which changes with the network and with a VPN that has a network card of
 * its own. Empty without a network. Connecting this way sends nothing; it only asks the system for the route.
 */
export const exit = (): Promise<string> =>
  new Promise((done) => {
    const s = createSocket('udp4');
    const over = (address: string) => {
      s.close();
      done(address);
    };
    s.once('error', () => over('')).connect(53, '1.1.1.1', () => {
      const { address } = s.address();
      over(address === '0.0.0.0' ? '' : address);
    });
  });

class Refused extends Error {}

export interface WayOptions {
  /** The proxy set on this computer now, as environment variables. */
  proxy: () => Promise<Record<string, string>>;
  /** Whether an address is this computer. */
  own?: (address: string) => boolean;
  exit?: () => Promise<string>;
}

interface Route {
  proxy: URL | undefined;
  /** Differs when a connection made before may no longer get anything through. */
  id: string;
}

export class Way {
  readonly #o: WayOptions;
  readonly #own: (address: string) => boolean;
  readonly #server = createServer((q, r) => void this.#plain(q, r));
  readonly #sockets = new Set<Duplex>();
  /** The route that each connection from the virtual machine took. */
  readonly #took = new Map<Duplex, string>();
  #asked = 0;
  #exit = '';
  #route: Promise<Route> = Promise.resolve({ proxy: undefined, id: '' });

  constructor(o: WayOptions) {
    this.#o = o;
    this.#own = o.own ?? isOwn;
    // A large upload may take longer than the limit Node has for a request.
    this.#server.requestTimeout = 0;
    this.#server.on('connection', (s) => this.#keep(s));
    this.#server.on('connect', (q, s, head) => void this.#tunnel(q.url ?? '', s, head));
  }

  /** Does nothing if it listens already. */
  async listen(port = PROXY_PORT): Promise<number> {
    if (!this.#server.listening)
      await new Promise<void>((done, failed) => {
        const wrong = (e: Error) =>
          failed(new Error(tr`Port ${port} of this computer, which Team Harness needs, cannot be used: ${e.message}`));
        this.#server.once('error', wrong).listen(port, '127.0.0.1', () => {
          this.#server.off('error', wrong);
          done();
        });
      });
    return (this.#server.address() as { port: number }).port;
  }

  async close() {
    const over = new Promise((done) => this.#server.close(done));
    for (const s of this.#sockets) s.destroy();
    await over;
  }

  /** Ends the connections that took a way that is no longer the one of this computer. Their programs connect again. */
  async look() {
    const { id } = await this.#via();
    for (const [s, took] of this.#took) if (took !== id) s.destroy();
  }

  #keep<T extends Socket>(s: T): T {
    this.#sockets.add(s);
    // Notices a connection that did not survive sleeping.
    s.setKeepAlive(true, 30_000);
    s.on('error', () => {});
    s.on('close', () => {
      this.#sockets.delete(s);
      this.#took.delete(s);
    });
    return s;
  }

  /** by: the connection that takes it. */
  async #via(by?: Duplex): Promise<Route> {
    if (Date.now() - this.#asked >= FRESH_MS) {
      this.#asked = Date.now();
      this.#route = Promise.all([this.#o.proxy(), (this.#o.exit ?? exit)()]).then(([env, address]) => {
        const at = env.HTTPS_PROXY ?? env.HTTP_PROXY;
        // Without a network for a moment, such as after sleeping, connections may well go on afterwards.
        this.#exit = address || this.#exit;
        return { proxy: at ? (URL.parse(at) ?? undefined) : undefined, id: `${this.#exit} ${at ?? ''}` };
      });
    }
    const route = await this.#route;
    if (by && !by.destroyed) this.#took.set(by, route.id);
    return route;
  }

  /** The target of a request, unless it is this computer. A name the proxy resolves is not looked up here. */
  #target(url: string) {
    const at = URL.parse(url);
    if (!at?.hostname) throw new Refused('not an address');
    // This also turns other ways of writing an address, such as 127.1, into the usual one.
    const host = at.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (/(^|\.)localhost$/.test(host) || (isIP(host) && this.#own(host))) throw new Refused('this computer');
    return { host, port: Number(at.port || 80), path: at.pathname + at.search };
  }

  /** Looks a name up and refuses it if it leads to this computer. */
  readonly #lookup: LookupFunction = (name, options, done) =>
    dnsLookup(name, options, (e, found, family) => {
      const all = Array.isArray(found) ? found.map((f) => f.address) : [found];
      if (!e && all.some((a) => this.#own(a))) return done(new Refused('this computer'), '', 4);
      done(e, found, family);
    });

  #open(host: string, port: number, proxy: URL | undefined): Promise<Socket> {
    return new Promise((done, failed) => {
      if (!proxy) {
        const s = this.#keep(connect({ host, port, lookup: this.#lookup }));
        s.setTimeout(CONNECT_MS, () => s.destroy(new Error('no answer')));
        s.once('error', failed).once('connect', () => done(s.setTimeout(0)));
        return;
      }
      const path = `${host.includes(':') ? `[${host}]` : host}:${port}`;
      const ask = request({ ...where(proxy), method: 'CONNECT', path, headers: { host: path, ...login(proxy) } });
      ask.setTimeout(CONNECT_MS, () => ask.destroy(new Error('no answer from the proxy')));
      ask.once('error', failed).once('connect', (r, s, head) => {
        this.#keep(s).setTimeout(0);
        if (r.statusCode !== 200) {
          s.destroy();
          return failed(new Error(`the proxy says ${r.statusCode}`));
        }
        if (head.length) s.unshift(head);
        done(s);
      });
      // A proxy that does not open tunnels answers as for any other request.
      ask.once('response', (r) => {
        r.destroy();
        failed(new Error(`the proxy says ${r.statusCode}`));
      });
      ask.end();
    });
  }

  async #tunnel(to: string, from: Duplex, head: Buffer) {
    from.on('error', () => {});
    try {
      const { host, port } = this.#target(`http://${to}`);
      const out = await this.#open(host, port, (await this.#via(from)).proxy);
      if (from.destroyed) return void out.destroy();
      from.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) out.write(head);
      // Each ends or breaks off with the other.
      pipeline(from, out, () => {});
      pipeline(out, from, () => {});
    } catch (e) {
      const text = `${(e as Error).message}\n`;
      from.end(
        `HTTP/1.1 ${status(e)}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
      );
    }
  }

  /** http:// without TLS, such as the packages of Ubuntu. */
  async #plain(q: IncomingMessage, r: ServerResponse) {
    const fail = (e: unknown) => {
      if (r.headersSent) return void r.destroy();
      r.writeHead(Number(status(e).slice(0, 3))).end(`${(e as Error).message}\n`);
    };
    try {
      const { host, port, path } = this.#target(q.url ?? '');
      const { proxy } = await this.#via(q.socket);
      const { 'proxy-connection': _, 'proxy-authorization': __, ...headers } = q.headers;
      const to = proxy
        ? { ...where(proxy), path: q.url, headers: { ...headers, ...login(proxy) } }
        : { host, port, path, headers, lookup: this.#lookup };
      const out = request({ ...to, method: q.method }, (answer) => {
        r.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        pipeline(answer, r, () => {});
      });
      out.on('error', fail);
      r.on('close', () => out.destroy());
      q.pipe(out);
    } catch (e) {
      fail(e);
    }
  }
}

const status = (e: unknown) => (e instanceof Refused ? '403 Forbidden' : '502 Bad Gateway');

const where = (proxy: URL) => ({ host: proxy.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.port || 80) });

const login = ({ username, password }: URL): Record<string, string> => {
  if (!username) return {};
  const pair = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  return { 'proxy-authorization': `Basic ${Buffer.from(pair).toString('base64')}` };
};
