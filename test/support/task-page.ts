// Plays a phone with the task page open (D-96): signs in with the link received in the chat, then encrypts every
// request itself. What the page looks like is not tested here.
import {
  answered,
  asked,
  hex,
  join,
  open,
  type Reply,
  type Request,
  random,
  seal,
  unhex,
} from '../../src/task-page/index.ts';

export type Ask = Request['ask'];

export class FakeDevice {
  readonly url: string;
  id: string;
  key: Uint8Array;
  /** How many milliseconds the phone's clock is ahead. */
  ahead = 0;
  /** The last envelope sent, for sending it again unchanged. */
  last: Uint8Array<ArrayBuffer> = new Uint8Array();

  constructor(link: string) {
    const [base = '', code = ''] = link.split('#');
    this.url = base;
    this.id = code.slice(0, 32);
    this.key = unhex(code.slice(32), 32) as Uint8Array;
  }

  /** The status and bytes the page received. */
  async post(body: Uint8Array<ArrayBuffer>) {
    const r = await fetch(`${this.url}ask`, { method: 'POST', body });
    return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
  }

  /** Returns undefined for what the service does not accept. */
  async ask(ask: Ask, o: Partial<Request> = {}): Promise<Reply | undefined> {
    const op = o.op ?? hex(random(16));
    const id = unhex(this.id, 16) as Uint8Array;
    this.last = join(id, seal(this.key, asked(this.id), { op, at: Date.now() + this.ahead, ...o, ask }));
    const { status, bytes } = await this.post(this.last);
    return status === 200 ? (open(this.key, answered(this.id, op), bytes) as Reply) : undefined;
  }

  /** Switches to its own ID and key, as the page does. */
  async enroll(name = 'iPhone'): Promise<boolean> {
    const mine = { id: hex(random(16)), key: random(32) };
    const r = await this.ask({ do: 'enroll', id: mine.id, key: hex(mine.key), name });
    if (r?.ok) Object.assign(this, mine);
    return !!r?.ok;
  }

  async value<T>(ask: Ask): Promise<T> {
    const r = await this.ask(ask);
    if (!r?.ok) throw new Error(r ? r.text : 'the service does not know this device');
    return r.value as T;
  }
}
