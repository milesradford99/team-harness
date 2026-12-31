// One pairing (D-85): the owner gets a command in a private chat that is valid for ten minutes and works once; they run
// it on their own computer and confirm;
// both sides show the same 6-digit number, and only a click on confirm in Feishu completes the pairing. If any step is
// not finished, nothing is left behind.
import { randomBytes } from 'node:crypto';
import type { Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { fingerprint, keyPin, pairingNumber } from './certificate.ts';
import { type Invite, unixScript, windowsScript } from './install.ts';
import type { Program } from './program.ts';
import { keyOf } from './store.ts';

const VALID_MS = 10 * 60_000;

export type Reply = (status: number, body: string) => void;

export interface Request {
  i: number;
  method: string;
  path: string;
  body: Buffer;
}

export interface Joining {
  name: string;
  system: string;
  cert: string;
}

/** A computer waiting for its owner to compare the numbers in Feishu. */
export interface Pending extends Joining {
  id: string;
  owner: Identity;
  number: string;
}

interface Open {
  id: string;
  code: string;
  owner: Identity;
  until: number;
  /** The computer handed in its certificate and waits for its owner to confirm. */
  joining?: { computer: Joining; i: number; reply: Reply };
}

export interface PairingOptions {
  host: string;
  port: number;
  cert: string;
  program: Program;
  /** Whether someone is pairing has changed: while nobody is, the port for pairing is closed. */
  changed: (open: boolean) => void;
  /** It was confirmed on the computer; asks the owner to compare. */
  confirm: (p: Pending) => void;
  /** Not paired: it expired or was replaced by a new command. */
  lapsed: (id: string, owner: Identity) => void;
}

/** The name is shown on cards and in prompts. */
const clean = (v: unknown, max: number) =>
  typeof v === 'string'
    ? v
        .replace(/[\p{C}<>`]/gu, '')
        .trim()
        .slice(0, max)
    : '';

export class Pairing {
  readonly #o: PairingOptions;
  readonly #open = new Map<string, Open>();

  constructor(o: PairingOptions) {
    this.#o = o;
  }

  get active(): boolean {
    return this.#open.size > 0;
  }

  /** Gives this person a new command and invalidates an earlier one that was not used up. */
  invite(owner: Identity): Invite & { id: string } {
    for (const o of this.#open.values()) if (keyOf(o.owner) === keyOf(owner)) this.#end(o, 410);
    const { host, port, cert, changed } = this.#o;
    const code = randomBytes(18).toString('base64url');
    const id = randomBytes(6).toString('hex');
    this.#open.set(code, { id, code, owner, until: Date.now() + VALID_MS });
    changed(true);
    return { id, host, port: port + 1, code, pin: keyPin(cert) };
  }

  /** Removes expired ones. */
  tick() {
    for (const o of this.#open.values()) if (Date.now() > o.until) this.#end(o, 410);
  }

  /** The owner clicked. Returns the computer to pair, or nothing if it expired. Only the owner can click. */
  decide(id: string, by: Identity, yes: boolean): Joining | 'other' | undefined {
    const o = [...this.#open.values()].find((x) => x.id === id && x.joining);
    if (!o?.joining) return undefined;
    if (keyOf(o.owner) !== keyOf(by)) return 'other';
    const { computer, reply } = o.joining;
    this.#open.delete(o.code);
    reply(yes ? 200 : 403, yes ? 'ok' : 'refused');
    if (!this.active) this.#o.changed(false);
    return computer;
  }

  /** Requests at the port for pairing. Always 404 if the token is wrong. */
  http({ i, method, path, body }: Request, reply: Reply) {
    const [, code = '', what = ''] = path.split('/');
    const o = this.#open.get(code);
    if (!o || Date.now() > o.until || o.joining) return reply(404, '');
    const { host, port, cert, program } = this.#o;
    const invite = { host, port: port + 1, code, pin: keyPin(cert) };
    if (method === 'GET' && what === 'sh') return reply(200, unixScript(invite));
    if (method === 'GET' && what === 'ps1') return reply(200, windowsScript(invite));
    if (method === 'GET' && what === 'program') return reply(200, JSON.stringify(program.files));
    if (method === 'GET' && what === 'invite')
      return reply(200, JSON.stringify({ owner: o.owner.name, host, port, cert }));
    if (method === 'POST' && what === 'pair') return this.#join(o, i, body, reply);
    reply(404, '');
  }

  /** The window on the computer was closed, so stops waiting. */
  gone(i: number) {
    for (const o of this.#open.values()) if (o.joining?.i === i) this.#end(o, 410);
  }

  #join(o: Open, i: number, body: Buffer, reply: Reply) {
    let computer: Joining;
    try {
      const v = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
      computer = { name: clean(v.name, 40) || tr`Unnamed computer`, system: clean(v.system, 40), cert: String(v.cert) };
      fingerprint(computer.cert);
    } catch {
      return reply(400, '');
    }
    o.joining = { computer, i, reply };
    this.#o.confirm({
      ...computer,
      id: o.id,
      owner: o.owner,
      number: pairingNumber(o.code, this.#o.cert, computer.cert),
    });
  }

  #end(o: Open, status: number) {
    this.#open.delete(o.code);
    o.joining?.reply(status, '');
    this.#o.lapsed(o.id, o.owner);
    if (!this.active) this.#o.changed(false);
  }
}
