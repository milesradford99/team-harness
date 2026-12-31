// Opens the ports the service asks for on the internal addresses of this computer (INV-18, INV-20). The service is not
// trusted: only addresses this computer has now, never 0.0.0.0, never the admin console.
import type { ChildProcess } from 'node:child_process';
import { tr } from '../lang/index.ts';
import { isInternal } from './network.ts';
import { CONSOLE_PORT, type Open } from './protocol.ts';

/** More than any team uses; it keeps a broken service from starting processes without end. */
const MOST = 50;
const [AGAIN_MS, AGAIN_MAX_MS] = [1000, 60_000];

export interface RelayOptions {
  /** The internal addresses this computer has now. */
  own: () => string[];
  forward: (address: string, port: number) => ChildProcess;
  log: (text: string) => void;
}

interface Port extends Open {
  child?: ChildProcess;
  error?: string;
  wait: number;
  next: number;
}

const keyOf = ({ address, port }: Open) => `${address} ${port}`;

/** What may be opened from what was asked for. */
export function allowed(asked: unknown, own: string[]): Open[] {
  const good = (Array.isArray(asked) ? asked : []).filter(
    (o): o is Open =>
      typeof o?.address === 'string' &&
      own.includes(o.address) &&
      isInternal(o.address) &&
      Number.isInteger(o.port) &&
      o.port >= 1024 &&
      o.port <= 65535 &&
      o.port !== CONSOLE_PORT,
  );
  return [...new Map(good.map((o) => [keyOf(o), { address: o.address, port: o.port }])).values()].slice(0, MOST);
}

export class Relay {
  readonly #o: RelayOptions;
  readonly #ports = new Map<string, Port>();
  #asked: unknown = [];

  constructor(o: RelayOptions) {
    this.#o = o;
  }

  want(asked: unknown) {
    this.#asked = asked;
    this.sync();
  }

  /** Called regularly: addresses come and go, and a port that failed is tried again. */
  sync(now = Date.now()) {
    const wanted = new Map(allowed(this.#asked, this.#o.own()).map((o) => [keyOf(o), o]));
    for (const [key, p] of this.#ports) {
      if (wanted.has(key)) continue;
      this.#ports.delete(key);
      p.child?.kill();
    }
    for (const [key, o] of wanted) {
      const p = this.#ports.get(key) ?? { ...o, wait: AGAIN_MS, next: 0 };
      this.#ports.set(key, p);
      if (!p.child && now >= p.next) this.#start(key, p);
    }
  }

  #start(key: string, p: Port) {
    const child = this.#o.forward(p.address, p.port);
    p.child = child;
    let said = '';
    child.stderr?.on('data', (b) => {
      said = (said + b).slice(-1000);
    });
    // It says nothing when it works.
    const works = setTimeout(() => {
      p.wait = AGAIN_MS;
      delete p.error;
    }, 5000);
    const over = (why: string) => {
      clearTimeout(works);
      if (p.child !== child) return;
      delete p.child;
      p.next = Date.now() + p.wait;
      p.wait = Math.min(p.wait * 2, AGAIN_MAX_MS);
      if (this.#ports.get(key) !== p) return;
      if (p.error !== why) this.#o.log(tr`Port ${p.port} on ${p.address} is not open: ${why}`);
      p.error = why;
    };
    child.once('error', (e) => over(e.message));
    child.once('close', () => over(said.trim().split('\n').at(-1) || tr`the connection ended`));
  }

  /** For people to look at. */
  list = (): (Open & { error?: string })[] =>
    [...this.#ports.values()].map(({ address, port, error }) => ({ address, port, ...(error ? { error } : {}) }));

  close() {
    this.want([]);
  }
}
