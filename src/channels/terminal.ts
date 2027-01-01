// The terminal adapter, for debugging and automated tests. Each input line is a command that mentions the bot.
// /say <text>       sends an ordinary message without mentioning the bot, only used as context (D-32)
// /thread <name>    switches the thread (each thread is its own session)
// /as <name>        switches the speaker (for automated tests that play several roles)
// /chat             returns to the main chat of the group, outside any thread (D-69)
// /private          switches to the private chat between the current speaker and the bot; there /say is a command too
// /quote <card> <text>  speaks in the main chat while quoting a card
// /group <name>     switches the group; names starting with ext- count as groups with people from outside the company
// /supplement [text]  sets the instructions of the group; without text there are none
// /click <card> <button>  clicks a button on a card as the current speaker (what to type is listed below the card);
//                   a form is submitted with what is chosen in each field, such as q0=1 q1=0,2
// Each output line is one item: `[thread] Bot: content`, or `[group/thread]` outside the default group, with `chat` for
// the main chat and `private <name>` for private chats; text that mentions someone starts with `@name`.
// A request's card only prints what changed: the answer, notes and panels are printed as things the bot says, and the
// last line is the state, starting with ⏳ ✓ ✗ ⏸ ■.
// Other cards are printed as lines starting with `[thread] Card <card id>:`, or `[private <name>] Card …` for private
// ones;
// feedback for clicking a card is printed as `[thread] Notice (to <speaker>): content`.
// A task in the main chat is one line: its name, its state, and how to open its thread or quote it.
// History is only kept in memory: the terminal does not need to catch up on messages after a restart.
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type {
  Card,
  CardButton,
  CardClick,
  CardForm,
  CardTarget,
  CardTone,
  ChannelAdapter,
  ChannelHandlers,
  EarlierPage,
  HistoryMessage,
  HistoryPage,
  Identity,
  SpaceInfo,
  ThreadRef,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

export interface TerminalOptions {
  input: Readable;
  output: Writable;
  /** The initial speaker. */
  user: string;
}

export interface TerminalChannel extends ChannelAdapter {
  /** Resolves when the input ends. */
  readonly closed: Promise<void>;
}

/** How many to return per page of history, the same as Feishu. */
const PAGE = 50;
/** The default group, written `terminal:main`. */
const MAIN = 'main';
/** In the terminal, the name is the id. */
const person = (name: string): Identity => ({ channel: 'terminal', id: name, name });

const BRAIN = person('brain');

/** The space of a private chat is called `dm-<name>`. */
const DM = 'dm-';

/** The thread shown at the start of each line, with the group's name outside the default group. */
function label({ space, thread }: ThreadRef): string {
  if (space.startsWith(DM)) return [tr`private ${space.slice(DM.length)}`, thread].filter(Boolean).join('/');
  return space === MAIN ? thread || 'chat' : `${space}/${thread || 'chat'}`;
}

const SIGN: Record<CardTone, string> = { working: '⏳', waiting: '⏸', done: '✓', failed: '✗', info: '■' };

/** How to click each button. */
const hint = (card: Card, b: CardButton) => tr`${b.label}: /click ${card.id} ${b.value}`;

/** Each question with its options, and how to submit them all. */
const formLines = (card: Card, { fields, more, submit }: CardForm): string[] => [
  ...fields.flatMap((f) => [
    `${f.label}${f.many ? tr` (choose any number)` : ''}`,
    ...f.options.map((o) => `  ${f.name}=${o.value} ${o.label}${o.description ? ` · ${o.description}` : ''}`),
  ]),
  `${more.label}: ${more.name}="…"`,
  `${hint(card, submit)} ${fields.map((f) => `${f.name}=… ${f.name}="…"`).join(' ')} ${more.name}="…"`,
];

/** `q0=1 q1=0,2 q1="and this"` as what was chosen and typed in each field. */
function filledIn(words: string): Pick<CardClick, 'picked' | 'typed'> {
  const all = [...words.matchAll(/(\w+)=(?:"([^"]*)"|(\S*))/g)];
  return {
    picked: Object.fromEntries(all.flatMap(([, name, , v]) => (v === undefined ? [] : [[name, v.split(',')]]))),
    typed: Object.fromEntries(all.flatMap(([, name, v]) => (v === undefined ? [] : [[name, v]]))),
  };
}

/** The content of a card except the title, one item per entry. */
const contentOf = (card: Card): string[] => [
  ...(card.answer ? [card.answer] : []),
  ...(card.link ? [tr`${card.link.label}: ${card.link.url}`] : []),
  ...card.lines,
  ...card.panels.flatMap((p) => [
    [`▸ ${p.title}`, ...p.lines.map((l) => `  ${l}`)].join('\n'),
    ...(p.buttons ?? []).map((b) => hint(card, b)),
  ]),
  ...(card.form ? formLines(card, card.form) : []),
  ...card.buttons.map((b) => hint(card, b)),
  ...(card.box ? [tr`${card.box.hint}: /click ${card.id} ${card.box.submit} ${card.box.name}="…"`] : []),
  ...(card.asides ?? []),
  ...(card.note ? [card.note] : []),
];

class Terminal implements TerminalChannel {
  readonly name = 'terminal';
  readonly closed: Promise<void>;
  readonly #input: Readable;
  readonly #output: Writable;
  #here: ThreadRef = { space: MAIN, thread: 'main' };
  #speaker: string;
  #seq = 0;
  /** How many threads were started. */
  #topics = 0;
  #rl: ReturnType<typeof createInterface> | undefined;
  #onClosed: () => void;
  /** Messages sent and received in each thread; the index is the cursor. */
  readonly #log = new Map<string, HistoryMessage[]>();
  /** What was last printed for each request card; updates only print what is new. */
  readonly #shown = new Map<string, Set<string>>();
  /** Card id → its entry in the history: updating a card changes that entry, and quoting finds it. */
  readonly #cards = new Map<string, HistoryMessage>();
  /** People who have spoken in each group. */
  readonly #seen = new Map<string, Set<string>>();

  /** The instructions of each group. */
  readonly #supplements = new Map<string, string>();

  constructor({ input, output, user }: TerminalOptions) {
    this.#input = input;
    this.#output = output;
    this.#speaker = user;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    this.#onClosed = resolve;
  }

  async start(handlers: ChannelHandlers) {
    this.#rl = createInterface({ input: this.#input, terminal: false });
    this.#rl.on('line', (raw) => {
      const line = raw.trim();
      if (line) this.#line(handlers, line);
    });
    this.#rl.on('close', () => this.#onClosed());
  }

  #line(handlers: ChannelHandlers, line: string) {
    const id = `t${++this.#seq}-${Date.now()}`;
    const thread = this.#here;
    const by = person(this.#speaker);
    const click = /^\/click\s+(\S+)\s+(\S+)(?:\s+(.+))?$/.exec(line);
    if (click) {
      const [, card = '', button = '', chosen] = click;
      const fb = handlers.click({ id, thread, card, button, ...(chosen ? filledIn(chosen) : {}), by });
      this.#print(label(thread), tr`Notice (to ${by.name}): ${fb.text}`);
      if (fb.ok && fb.card) this.#printCard(label(thread), fb.card);
      return;
    }
    const supplement = /^\/supplement(?:\s+(.+))?$/.exec(line);
    if (supplement) return void this.#supplements.set(thread.space, supplement[1] ?? '');
    if (this.#move(line)) return this.#print(label(this.#here), `(${this.#speaker})`);
    const quote = /^\/quote\s+(\S+)\s+(.+)$/.exec(line);
    const quotes = quote && this.#cards.get(quote[1] as string);
    const say = /^\/say\s+(.+)$/.exec(line);
    const text = quote?.[2] ?? say?.[1] ?? line;
    const mentionsBrain = !say || !!thread.private;
    this.#seen.set(thread.space, (this.#seen.get(thread.space) ?? new Set()).add(by.name));
    this.#record(thread, { id, sender: by, text, fromBrain: false, mentionsBrain });
    handlers.message({ id, thread, sender: by, text, mentionsBrain, ...(quotes ? { quotes } : {}) });
  }

  /** Speaks somewhere else or as someone else; returns false if it is not such a command. */
  #move(line: string): boolean {
    const { space, thread, private: dm } = this.#here;
    const cmd = /^\/(group|thread|as)\s+(\S+)$/.exec(line);
    if (cmd) {
      const name = cmd[2] as string;
      if (cmd[1] === 'as') this.#speaker = name;
      else if (cmd[1] === 'group') this.#here = { space: name, thread };
      else this.#here = { ...this.#here, thread: name };
    } else if (line === '/private') this.#here = { space: `${DM}${this.#speaker}`, thread: '', private: true };
    else if (line === '/chat') this.#here = { space: dm ? MAIN : space, thread: '' };
    else return false;
    return true;
  }

  #print(where: string, text: string) {
    this.#output.write(`[${where}] ${text}\n`);
  }

  #printCard(where: string, card: Card) {
    for (const l of [card.title, ...contentOf(card)]) this.#print(where, tr`Card ${card.id}: ${l}`);
  }

  #record(t: ThreadRef, m: HistoryMessage) {
    this.#log.set(label(t), [...(this.#log.get(label(t)) ?? []), { ...m, at: Date.now() }]);
  }

  #said(id: string, text: string): HistoryMessage {
    return { id, sender: BRAIN, text, fromBrain: true, mentionsBrain: false };
  }

  #say(t: ThreadRef, text: string) {
    this.#record(t, this.#said(String(++this.#seq), text));
    this.#print(label(t), tr`Bot: ${text}`);
  }

  async send(t: ThreadRef, text: string, at: string[] = []) {
    this.#say(t, [...at.map((k) => `@${k.slice(k.indexOf(':') + 1)}`), text].join(' '));
  }

  /** In private chats, people whose name starts with ext- cannot be reached. */
  async show(to: CardTarget, card: Card, ref = `k${++this.#seq}-${Date.now()}`): Promise<string> {
    if ('person' in to) {
      const name = to.person.slice(to.person.indexOf(':') + 1);
      if (name.startsWith('ext-')) throw new Error(tr`${name} is outside the app's availability scope`);
      this.#printCard(tr`private ${name}`, card);
      return ref;
    }
    if (!card.live && !card.task) {
      this.#printCard(label(to), card);
      return ref;
    }
    // While running, only prints what is being done; the answer being written and the steps are not printed each time.
    const status = `${SIGN[card.tone]} ${card.task ? `${card.task} · ` : ''}${card.title}`;
    const at = (card.at ?? []).map((k) => `@${k.slice(k.indexOf(':') + 1)}`).join(' ');
    const entry = [
      ...(card.about ? [tr`Open thread: /thread ${card.about.thread}, quote: /quote ${card.id} <text>`] : []),
      ...(card.topics ?? []).map((t) => tr`Open the thread of "${t.name}": /thread ${t.thread.thread}`),
    ];
    const doing = [...card.lines, ...(card.asides ?? []), ...card.buttons.map((b) => hint(card, b))];
    const content = card.tone === 'working' || card.frozen ? doing : contentOf(card);
    const all = [...(at ? [at] : []), ...content, ...entry, status];
    const before = this.#shown.get(ref) ?? new Set();
    for (const l of all) if (!before.has(l)) this.#print(label(to), tr`Bot: ${l}`);
    if (!this.#shown.has(ref)) this.#record(to, this.#said(ref, ''));
    const kept = this.#log.get(label(to))?.find((m) => m.id === ref);
    if (kept) {
      kept.text = all.join('\n');
      this.#cards.set(card.id, kept);
    }
    // Only the latest state is remembered, so that returning to an earlier state prints it again.
    this.#shown.set(ref, new Set([...all, ...[...before].filter((l) => !/^[⏳⏸✓✗■]/u.test(l))]));
    return ref;
  }

  link(): undefined {}

  async space(name: string): Promise<SpaceInfo> {
    return { name, external: name.startsWith('ext-'), members: [...(this.#seen.get(name) ?? [])].map(person) };
  }

  supplement = async (space: string) => this.#supplements.get(space) ?? '';

  async invite(space: string, { people }: { people: string[] }) {
    const inside = this.#seen.get(space) ?? new Set<string>();
    for (const p of people) inside.add(p.slice(p.indexOf(':') + 1));
    this.#seen.set(space, inside);
  }

  async open({ space, private: dm }: ThreadRef & { ref: string }, text: string): Promise<ThreadRef> {
    const t: ThreadRef = { space, thread: `task${++this.#topics}`, ...(dm ? { private: dm } : {}) };
    this.#say(t, text);
    return t;
  }

  /** The terminal cannot send attachments, so nobody will come to fetch them. */
  async download() {
    throw new Error(tr`The terminal does not support attachments`);
  }

  async sendFile(t: ThreadRef, name: string, data: Buffer) {
    this.#print(label(t), tr`[file ${name}, ${data.length} bytes]`);
  }

  async history(t: ThreadRef, cursor: string | undefined): Promise<HistoryPage> {
    const list = this.#log.get(label(t)) ?? [];
    const from = Math.min(Number(cursor ?? 0) || 0, list.length);
    return { messages: list.slice(from), cursor: list.length ? String(list.length) : cursor, omitted: 0 };
  }

  async earlier(t: ThreadRef, before: number): Promise<EarlierPage> {
    const all = (this.#log.get(label(t)) ?? []).filter((m) => Number(m.at) < before);
    const messages = all.slice(-PAGE);
    return { messages, next: all.length > PAGE ? messages[0]?.at : undefined };
  }

  async message(t: ThreadRef, id: string): Promise<HistoryMessage | undefined> {
    return (this.#log.get(label(t)) ?? []).find((m) => m.id === id);
  }

  async stop() {
    this.#rl?.close();
  }
}

export const createTerminalChannel = (o: TerminalOptions): TerminalChannel => new Terminal(o);
