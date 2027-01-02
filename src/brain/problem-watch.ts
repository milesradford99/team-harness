// Hands the service's problems to an agent (D-136): the console chooses an admin and a bot, that admin agrees on a
// private card, and from then on new problems are analyzed once a day as a background task in their private chat, with
// their access. Without their consent nothing runs: it would be speaking for them (INV-15).
// The console and the service are two processes and share one row in the database.
import type { Card, Identity, PressResult } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { type Analysis, privateWith, type Task } from '../session/index.ts';
import { no } from './access-config.ts';
import { digest, type Handed, handedNow, MAX_LISTED, unhandled } from './problem-digest.ts';
import { type Problem, problemsSince } from './problems.ts';
import type { State } from './state.ts';

const PREFIX = 'problems:';
const YES = 'yes';
/** The part of history that is looked at, and after which a problem that is gone counts as solved. */
export const LOOKED_MS = 7 * 24 * 3600_000;
/** When people start to work, in the time zone of the service. */
export const DAILY_AT = 9;

export interface Watching {
  /** Who it runs as, `channel:id`, and which bot does it; the first bot has no id. */
  who: string;
  bot?: string;
  /** What that bot is called; only if there are several. */
  botName?: string;
  /** new: the card was not sent yet. off: turned off, the card may still have to be replaced. */
  state: 'new' | 'asking' | 'on' | 'off';
  card: string;
  /** Why it does not work right now. */
  trouble?: string;
  /** Someone clicked "Analyze now". */
  run?: boolean;
  handed: Handed;
  /** The last time it looked, and the task if there was something to analyze. */
  last?: { at: number; kinds: number; task?: number };
}

/** The row both processes use. */
export class WatchedProblems {
  readonly #db: State['db'];

  constructor(db: State['db']) {
    this.#db = db;
    db.exec('CREATE TABLE IF NOT EXISTS problem_watch (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)');
  }

  get(): Watching | undefined {
    const r = this.#db.prepare('SELECT json FROM problem_watch').get();
    return r && (JSON.parse(String(r.json)) as Watching);
  }

  /** From the console: asks this admin. What was analyzed before stays known. */
  ask(w: Pick<Watching, 'who' | 'bot' | 'botName'>) {
    const handed = this.get()?.handed ?? {};
    this.#put({ ...w, state: 'new', card: `${PREFIX}${Date.now()}`, handed });
  }

  set(change: Partial<Watching>) {
    const now = this.get();
    if (now) this.#put({ ...now, ...change });
  }

  #put = (w: Watching) =>
    void this.#db.prepare('INSERT OR REPLACE INTO problem_watch (id, json) VALUES (1, ?)').run(JSON.stringify(w));

  /** The task of the last analysis is not done yet. */
  busy(): boolean {
    const task = this.get()?.last?.task;
    if (task === undefined) return false;
    const sql = `SELECT 1 FROM turns t JOIN tasks k ON k.thread_key = t.thread_key
                 WHERE k.id = ? AND t.status IN ('pending', 'running', 'held')`;
    return !!this.#db.prepare(sql).get(task);
  }
}

/** What the agent is asked to do. Shown on the card word for word, as it counts as what the admin said. */
export const WORDS = tr`Analyze the problems that occurred while the service was running. Fix what can be fixed. For what needs a person, list who has to do what, where, and how to check it. For bugs of Team Harness itself, prepare a report that I can submit.`;

export interface ProblemWatchOptions {
  state: State;
  /** Only admins on this channel can get a card. */
  channel: string;
  tell: (card: Card, people: string[]) => Promise<boolean>;
  settle: (card: Card) => Promise<void>;
  assign: (main: NonNullable<ReturnType<typeof privateWith>>, a: Analysis) => Promise<Task>;
  /** Only tests change these. */
  problems?: () => Problem[];
  now?: () => number;
}

export class ProblemWatch {
  readonly #o: ProblemWatchOptions;
  readonly #row: WatchedProblems;

  constructor(o: ProblemWatchOptions) {
    this.#o = o;
    this.#row = new WatchedProblems(o.state.db);
  }

  #now = () => this.#o.now?.() ?? Date.now();

  /** Looks every few seconds. */
  async tend(): Promise<void> {
    const w = this.#row.get();
    if (!w || (w.state === 'off' && !w.card)) return;
    if (w.state === 'off') {
      this.#row.set({ card: '' });
      return this.#o.settle(result(w.card, tr`Problem analysis was turned off`));
    }
    if (!new Grants(this.#o.state.db, 'brain').isAdmin(w.who))
      return this.#row.set({
        state: 'off',
        trouble: tr`Turned off, because the person it ran for is no longer an admin`,
      });
    if (w.state === 'new') return this.#ask(w);
    if (w.state === 'on' && !this.#row.busy() && (w.run || this.#due(w))) await this.#analyze(w);
  }

  #due(w: Watching): boolean {
    const today = new Date(this.#now()).setHours(DAILY_AT, 0, 0, 0);
    return this.#now() >= today && (w.last?.at ?? 0) < today;
  }

  async #ask(w: Watching) {
    // Recorded first: if the service stops halfway, no second card is sent.
    this.#row.set({ state: 'asking' });
    const sent = w.who.startsWith(`${this.#o.channel}:`) && (await this.#o.tell(this.#card(w), [w.who]));
    if (!sent)
      this.#row.set({
        state: 'off',
        card: '',
        trouble: tr`The card could not be sent. Ask them to send the bot a message first`,
      });
  }

  #card(w: Watching): Card {
    return {
      ...{ id: w.card, tone: 'waiting', title: tr`Let the bot analyze problems of the service?`, panels: [] },
      lines: [
        ...(w.botName ? [tr`Bot: "${w.botName}"`] : []),
        tr`It then does this in your private chat, with your access:`,
        WORDS,
        tr`Now, and at ${DAILY_AT}:00 on days with new problems. Names, addresses and credentials are removed first; from groups that can read sensitive repositories it only gets the kind of problem and how often it occurred.`,
      ],
      buttons: [{ label: tr`Agree`, value: YES, style: 'primary' }],
      note: tr`You can turn it off at any time on the "Service status" page of the admin console. What needs approval still has to be approved.`,
    };
  }

  /** Returns undefined for other cards. */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    if (!card.startsWith(PREFIX)) return undefined;
    const w = this.#row.get();
    if (w?.card !== card || w.state !== 'asking' || button !== YES) return no(tr`This card is no longer valid`);
    if (`${by.channel}:${by.id}` !== w.who) return no(tr`Only the person it runs for can agree to this`);
    this.#row.set({ state: 'on', run: true });
    const done = result(card, tr`The bot analyzes problems of the service`);
    void this.#o.settle(done);
    return { ok: true, text: tr`Agreed`, card: done };
  }

  async #analyze(w: Watching) {
    const { state, problems, assign } = this.#o;
    // Recorded first: whatever goes wrong below, it is not tried again every few seconds.
    this.#row.set({ run: false, last: { at: this.#now(), kinds: 0 }, trouble: undefined });
    const all = problems?.() ?? problemsSince(state, this.#now() - LOOKED_MS);
    const list = (w.run ? all.filter((p) => !p.minor) : unhandled(all, w.handed)).slice(0, MAX_LISTED);
    const last = { at: this.#now(), kinds: list.length };
    this.#row.set({ last });
    if (!list.length) return;
    const at = w.who.indexOf(':');
    const name = new AccessHistory(state.db).nameOf(w.who);
    const who = { channel: w.who.slice(0, at), id: w.who.slice(at + 1), name };
    const chat = privateWith(state.db, who, w.bot);
    if (!chat) return this.#row.set({ trouble: tr`${name} has to send this bot a private message first` });
    const main = { space: chat.space, thread: '', private: true as const, ...(w.bot ? { bot: w.bot } : {}) };
    try {
      const task = await assign(main, {
        ...{ who, title: tr`Analyze runtime problems`, prompt: WORDS, problems: digest(list, all) },
        opening: tr`**Started by the service**, as ${name} agreed\n${list.length} kinds of problems were collected. They are listed on the "Service status" page of the admin console.`,
      });
      this.#row.set({ last: { ...last, task: task.id }, handed: handedNow(all, w.handed, list) });
    } catch (e) {
      this.#row.set({ trouble: (e as Error).message });
    }
  }
}

const result = (id: string, title: string): Card => ({
  ...{ id, title, lines: [], tone: 'info', panels: [], buttons: [] },
});
