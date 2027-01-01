// The service side of the task page (D-96, INV-20): opens the request, recognizes who it is by the key, hands over to
// the session layer and encrypts the answer. Access is not decided here:
// the session layer uses the same entry as for clicks and messages in the chat, and this only says who it is and what
// was clicked.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChannelAdapter, Identity, Inbox, InboxDetail, TaskPageDesk, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { pageFiles } from './assets.ts';
import { DOOR, Door } from './door.ts';
import type { Ask, Refusal, Reply, Request, Room } from './protocol.ts';
import { answered, asked, hex, ID_BYTES, KEY_BYTES, open, seal, unhex } from './seal.ts';
import { type Device, LINK_MS, TaskPageStore } from './store.ts';

/**
 * How far from now the time of a request may be. This is against someone who listened in and sends it again much later;
 * if the clock of a phone is wrong, the page corrects it by the time of the service and sends it again.
 */
const WINDOW_MS = 5 * 60_000;
const MAX_NAME = 40;
/** A group can have several bots, each on its own (D-88). */
const roomId = ({ space, bot }: ThreadRef) => `${bot ?? ''}|${space}`;
const FAILED = tr`It did not work. Try again later`;
/** Comes from the page, so only its shape is made sure of here; whether the choices exist is checked by the core. */
const pickedOf = (raw: object): Record<string, string[]> =>
  Object.fromEntries(Object.entries(raw).map(([name, v]) => [name, [v].flat().map(String)]));
const typedOf = (raw: object): Record<string, string> =>
  Object.fromEntries(Object.entries(raw).map(([name, v]) => [name, String(v)]));

export interface TaskPageOptions {
  db: DatabaseSync;
  /** The address in the links. */
  host: string;
  /** Where to listen, if that is not host (D-122). */
  listen?: string;
  port: number;
  channel: ChannelAdapter;
  /** Only there once the session layer is ready. */
  inbox: () => Inbox;
  /** The time zone the page writes times in; without one it uses that of the device. */
  zone?: () => string | undefined;
  /** Turns the Markdown an agent wrote into a web page; all text in it has to be escaped. */
  render: (markdown: string) => string;
  /** The arguments for running a file in bubblewrap. */
  box: (child: string) => string[];
  inside: (host: string) => boolean;
  log: (msg: string, level?: 'warn' | 'info') => void;
  now?: () => number;
}

export interface TaskPage extends TaskPageDesk {
  open(): void;
  close(): void;
  /** Handles a piece of encrypted content; tests use it directly. */
  answer(sealed: Uint8Array): Promise<Uint8Array | undefined>;
}

class Refused extends Error {
  readonly why: Refusal;
  constructor(why: Refusal, text: string) {
    super(text);
    this.why = why;
  }
}

class TaskPageService implements TaskPage {
  readonly #o: TaskPageOptions;
  readonly #store: TaskPageStore;
  readonly #door: Door;
  readonly #now: () => number;
  /** Nothing from before this start is accepted: it is not known any more what was received earlier. */
  readonly #since: number;
  /**
   * Actions received → the time they carried. Those older than WINDOW_MS are not accepted anyway and need not be
   * remembered.
   */
  readonly #seen = new Map<string, number>();

  constructor(o: TaskPageOptions) {
    if (!o.inside(o.host))
      throw new Error(tr`${o.host} is not an internal address; the task page can only listen on internal addresses`);
    this.#o = o;
    this.#now = o.now ?? Date.now;
    this.#since = this.#now();
    this.#store = new TaskPageStore(o.db, this.#now);
    const setup = { host: o.listen ?? o.host, port: o.port, files: pageFiles() };
    this.#door = new Door({ setup, host: o.host, box: o.box(DOOR), answer: (b) => this.answer(b), log: o.log });
  }

  open = () => this.#door.start();
  close = () => this.#door.close();

  /** The key comes after the #: the browser does not send that part, so nobody listening in can see it. */
  async invite(who: Identity, room: ThreadRef) {
    const { id, key } = this.#store.invite(who, room);
    const host = this.#o.host.includes(':') ? `[${this.#o.host}]` : this.#o.host;
    await this.#o.channel.show(room, {
      ...{ id: `task-page:${id}`, tone: 'info', title: tr`Open the task page`, panels: [], buttons: [] },
      lines: [
        tr`See and handle all your tasks in one place, on a computer or phone connected to the company network.`,
        tr`The link is valid for ${LINK_MS / 60_000} minutes and works only once. It signs in as you, so do not forward it.`,
      ],
      link: { label: tr`Open the task page`, url: `http://${host}:${this.#o.port}/#${id}${hex(key)}`, inside: true },
    });
  }

  leave = (who: Identity) => this.#store.leave(who);

  async answer(sealed: Uint8Array): Promise<Uint8Array | undefined> {
    const id = hex(sealed.subarray(0, ID_BYTES));
    const link = this.#store.link(id);
    const from = link ?? this.#store.device(id);
    if (!from) return undefined;
    let request: Request;
    try {
      request = open(from.key, asked(id), sealed.subarray(ID_BYTES)) as Request;
    } catch {
      return undefined;
    }
    const reply = await this.#reply(from, !!link, request).catch((e: Error): Reply => {
      if (!(e instanceof Refused)) this.#o.log(tr`Error handling a request of the task page: ${e.message}`);
      const refused = e instanceof Refused ? { why: e.why, text: e.message } : { why: 'no' as const, text: FAILED };
      return { ...this.#clock(), ok: false, ...refused };
    });
    return seal(from.key, answered(id, String(request.op)), reply);
  }

  #clock = () => ({ now: this.#now(), zone: this.#o.zone?.() });

  async #reply(from: Device, fromLink: boolean, { op, at, ask, have }: Request): Promise<Reply> {
    this.#once(`${from.id}:${op}`, at);
    if (typeof op !== 'string' || typeof ask !== 'object') throw new Refused('no', FAILED);
    if (fromLink !== (ask.do === 'enroll')) throw new Refused('no', FAILED);
    const value =
      ask.do === 'enroll' ? await this.#enroll(from, ask) : await this.#do(from, ask, `task-page:${from.id}:${op}`);
    // The page asks these two every few seconds, and mostly nothing has changed.
    if (ask.do !== 'list' && ask.do !== 'open') return { ...this.#clock(), ok: true, value };
    const tag = createHash('sha256')
      .update(JSON.stringify(value) ?? '')
      .digest('hex');
    return { ...this.#clock(), ok: true, tag, ...(tag === have ? {} : { value }) };
  }

  #once(op: string, at: number) {
    const now = this.#now();
    if (!(Math.abs(now - at) < WINDOW_MS && at >= this.#since))
      throw new Refused('clock', tr`The clock of this device is not right`);
    if (this.#seen.has(op)) throw new Refused('repeat', tr`Already received`);
    for (const [old, when] of this.#seen) if (now - when > WINDOW_MS) this.#seen.delete(old);
    this.#seen.set(op, at);
  }

  async #enroll(link: Device, ask: Extract<Ask, { do: 'enroll' }>) {
    const key = unhex(String(ask.key), KEY_BYTES);
    if (!key || !unhex(String(ask.id), ID_BYTES)) throw new Refused('no', FAILED);
    const name = String(ask.name).slice(0, MAX_NAME) || tr`Unknown device`;
    if (!this.#store.enroll(link, { id: ask.id, key, name })) throw new Refused('no', tr`The link was already used`);
    const text = tr`You signed in to the task page on a new device: ${name}. If this was not you, send /tasks off to sign out all devices.`;
    await this.#o.channel
      .send(link.room, text)
      .catch((e: Error) =>
        this.#o.log(tr`Cannot tell ${link.who.name} about the sign-in on a new device: ${e.message}`),
      );
    return true;
  }

  async #do({ who, room, id: device }: Device, ask: Ask, op: string): Promise<unknown> {
    const inbox = this.#o.inbox();
    if (ask.do === 'list') return { name: who.name, ...(await inbox.list(who)) };
    if (ask.do === 'open') return this.#detail(await inbox.open(who, String(ask.id)));
    if (ask.do === 'press') {
      const picked = ask.picked ? { picked: pickedOf(ask.picked) } : {};
      const typed = ask.typed ? { typed: typedOf(ask.typed) } : {};
      return inbox.press(who, String(ask.id), String(ask.button), {
        op,
        basis: Number(ask.basis),
        ...picked,
        ...typed,
      });
    }
    if (ask.do === 'say') return inbox.say(who, String(ask.id), String(ask.text), op);
    if (ask.do === 'search') return inbox.search(who, String(ask.text));
    if (ask.do === 'rooms')
      return (await inbox.rooms(who)).map(({ thread, name }): Room => ({ id: roomId(thread), name }));
    if (ask.do === 'new') {
      const at = ask.room ? (await inbox.rooms(who)).find((r) => roomId(r.thread) === ask.room)?.thread : room;
      return at
        ? inbox.ask(who, at, String(ask.text), op)
        : { ok: false, text: tr`You cannot start tasks in this group at the moment` };
    }
    if (ask.do === 'leave') return this.#store.remove(device);
    throw new Refused('no', FAILED);
  }

  #detail = (d: InboxDetail | undefined) => d && { ...d, answer: '', html: d.answer && this.#o.render(d.answer) };
}

export const createTaskPage = (o: TaskPageOptions): TaskPage => new TaskPageService(o);
