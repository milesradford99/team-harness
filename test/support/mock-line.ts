// A mock network line (D-77): the local HTTP proxy of a VPN program, an ISP that can only be reached through it (SOCKS5
// with a username and password), and a few hosts at the other end: `model.test` (HTTPS, with the mock model behind it)
// and `trace.test` (which reports the exit it sees).
// These domains do not resolve on this machine, so a request that bypasses the line always fails; who it went through
// and where it went is recorded.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { createServer as tlsServer } from 'node:tls';

export const ISP = { host: 'isp.test', port: 1080, user: 'house', password: 'isp-secret-7' };
export const VPN_EXIT = { ip: '198.51.100.20', region: 'JP' };
export const ISP_EXIT = { ip: '203.0.113.30', region: 'US' };

export class MockLine {
  /** The target of each hop, as `host:port`. */
  readonly vpn: string[] = [];
  readonly isp: string[] = [];
  /** What the other side sees now for traffic leaving through the VPN or the ISP. */
  readonly exits = { vpn: { ...VPN_EXIT }, isp: { ...ISP_EXIT } };
  /** The VPN program is closed: the port accepts and then disconnects at once. */
  down = false;
  /** The website that reports the exit takes this long to answer. */
  slowMs = 0;
  proxy = '';
  caFile = '';
  readonly #servers: Server[] = [];
  readonly #open = new Set<Socket>();
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
  }

  async #listen(s: Server): Promise<number> {
    this.#servers.push(s);
    s.on('connection', (c) => {
      this.#open.add(c);
      c.on('error', () => {}).on('close', () => this.#open.delete(c));
    });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    return (s.address() as AddressInfo).port;
  }

  /** https: a few other hosts, whose TLS is opened here and passed to this local address. */
  async start(modelUrl: string, https: Record<string, string> = {}) {
    const cert = this.#makeCert(['model.test', ...Object.keys(https)]);
    const model = Number(new URL(modelUrl).port);
    const tls = await this.#listen(tlsServer(cert, (c) => splice(c, model)));
    const trace = (who: 'vpn' | 'isp') =>
      this.#listen(
        httpServer((_, r) => {
          const said = `fl=1\nip=${this.exits[who].ip}\nts=1\nloc=${this.exits[who].region}\n`;
          setTimeout(() => r.end(said), this.slowMs);
        }),
      );
    const hosts: Record<string, number> = { 'model.test:443': tls, 'model.test:80': model };
    for (const [host, url] of Object.entries(https)) {
      hosts[`${host}:443`] = await this.#listen(tlsServer(cert, (c) => splice(c, Number(new URL(url).port))));
    }
    const socks = await this.#listen(this.#socks({ ...hosts, 'trace.test:80': await trace('isp') }));
    // An address this machine can reach too, also reachable through the line: for testing whether a broken line falls
    // back to this machine.
    const vpn = {
      ...hosts,
      [new URL(modelUrl).host]: model,
      'trace.test:80': await trace('vpn'),
      [`${ISP.host}:${ISP.port}`]: socks,
    };
    this.proxy = `http://127.0.0.1:${await this.#listen(this.#connectProxy(vpn))}`;
  }

  #connectProxy(hosts: Record<string, number>): Server {
    return createServer((c) => {
      if (this.down) return c.destroy();
      c.once('data', (d) => {
        // Records the first words of anything that is not CONNECT, to find out who connected.
        const said = d.toString('latin1');
        const to = /^CONNECT (\S+) /.exec(said)?.[1] ?? `? ${JSON.stringify(said.split('\r\n')[0]?.slice(0, 200))}`;
        this.vpn.push(to);
        const port = hosts[to];
        if (!port) return c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        c.write('HTTP/1.1 200 Connection established\r\n\r\n');
        splice(c, port);
      });
    });
  }

  #socks(hosts: Record<string, number>): Server {
    const next = (c: Socket) => once(c, 'data').then(([d]) => d as Buffer);
    return createServer(async (c) => {
      try {
        await next(c);
        c.write(Buffer.from([5, 2]));
        const who = await next(c);
        const n = who[1] ?? 0;
        const good = who.subarray(2, 2 + n).toString() === ISP.user && who.subarray(3 + n).toString() === ISP.password;
        c.write(Buffer.from([1, good ? 0 : 1]));
        if (!good) return c.end();
        const ask = await next(c);
        const size = ask[4] ?? 0;
        const to = `${ask.subarray(5, 5 + size)}:${ask.readUInt16BE(5 + size)}`;
        this.isp.push(to);
        const port = hosts[to];
        c.write(Buffer.from([5, port ? 0 : 4, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (port) splice(c, port);
        else c.end();
      } catch {}
    });
  }

  #makeCert(names: string[]) {
    const at = (name: string) => join(this.#dir, name);
    this.caFile = at('model.crt');
    writeFileSync(
      at('cnf'),
      `[req]\ndistinguished_name=d\nx509_extensions=e\n[d]\n[e]\nsubjectAltName=${names.map((n) => `DNS:${n}`).join()}\n`,
    );
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=model.test'];
    execFileSync('openssl', [...args, '-config', at('cnf'), '-keyout', at('model.key'), '-out', this.caFile], {
      stdio: 'ignore',
    });
    return { key: readFileSync(at('model.key')), cert: readFileSync(this.caFile) };
  }

  /** Drops the connections already open. */
  drop() {
    for (const c of this.#open) c.destroy();
  }

  async stop() {
    for (const s of this.#servers) s.close();
    for (const c of this.#open) c.destroy();
  }
}

/** Joins a connection to a port on this machine. */
function splice(c: Socket, port: number) {
  const up = connect(port, '127.0.0.1');
  up.on('error', () => {}).on('close', () => c.destroy());
  c.on('close', () => up.destroy());
  c.pipe(up).pipe(c);
}
