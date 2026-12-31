// Where the agent on the computer reaches the model: a port only on this machine that sends requests back to the
// service over the same connection, where the credentials are added before asking the model (INV-01).
// The path carries a random token for this turn, so other programs on the computer cannot use it.
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Head, pieces } from '../frames.ts';

/** Headers that only matter for this part of the connection or would mislead the service are not passed on. */
const SKIP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'expect']);

export class ModelPort {
  readonly #say: (head: Head, body?: Uint8Array) => void;
  readonly #waiting = new Map<number, ServerResponse>();
  readonly #ticket = randomBytes(16).toString('hex');
  readonly #server: Server;
  #seq = 0;

  constructor(say: (head: Head, body?: Uint8Array) => void) {
    this.#say = say;
    this.#server = createServer((req, res) => {
      const prefix = `/${this.#ticket}/`;
      if (!req.url?.startsWith(prefix)) return void res.writeHead(403).end();
      const i = ++this.#seq;
      this.#waiting.set(i, res);
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !SKIP.has(k)));
      this.#say({ t: 'ask', i, method: req.method, path: req.url.slice(prefix.length - 1), headers });
      req.on('data', (b: Buffer) => {
        for (const p of pieces(b)) this.#say({ t: 'ask-data', i }, p);
      });
      req.on('end', () => this.#say({ t: 'ask-end', i }));
      res.on('close', () => {
        if (this.#waiting.delete(i)) this.#say({ t: 'ask-gone', i });
      });
    });
  }

  /** Returns the address for the agent. */
  async open(): Promise<string> {
    await new Promise<void>((done, failed) => this.#server.once('error', failed).listen(0, '127.0.0.1', done));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/${this.#ticket}`;
  }

  receive(head: Head, body: Buffer) {
    const i = Number(head.i);
    const res = this.#waiting.get(i);
    if (!res) return;
    if (head.t === 'head') res.writeHead(Number(head.status), head.headers as Record<string, string>);
    if (head.t === 'data') res.write(body);
    if (head.t !== 'end' && head.t !== 'broken') return;
    this.#waiting.delete(i);
    if (head.t === 'end') res.end();
    else if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  }

  close() {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}
