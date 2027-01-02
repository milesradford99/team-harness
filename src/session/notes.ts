// Notes in threads (D-52, D-59): placed into the session when the thread starts, credited at the end of an answer,
// collected when a turn ends, compared with and without, and written into team rules.
// How notes are stored and put together is in the memory module; this file only decides when, and where on the card.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CardPanel,
  ComparisonSide,
  Executor,
  NoteBook,
  SessionNote,
  SessionRepo,
  TextFile,
  TurnRequest,
} from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import type { Turn } from './store.ts';
import { type TopicNoteState, TopicNoteStore } from './topic-notes.ts';

/** A private chat has no group; the built-in description of notes mentions one. */
export const PRIVATE_NOTES =
  'This is a private chat with one person, so there is no group and `group/` is not used. Put notes that concern only them in `personal/` and all others in `global/`.';

export interface TopicNotesOptions {
  db: DatabaseSync;
  book: NoteBook;
  bots: Bots;
  /** Which group the thread is in (`channel:space`). */
  scope: (turn: Turn) => string;
  log: (msg: string) => void;
  /** How many model requests a session has sent so far (from the usage records). */
  requests: (sessionKey: string) => number;
  /**
   * The repositories placed in advance for this thread; the temporary sessions of a comparison get the same ones, or
   * both would have to fetch them first.
   */
  repos: (turn: Turn) => Promise<SessionRepo[]>;
}

/** The card of this turn: what it is doing, the answer, the panels, and things to mention. */
export interface TurnOutput {
  now(text: string): void;
  answer(text: string): void;
  fold(panel: CardPanel): void;
  fact(text: string): void;
  /** A fact saying that something did not work (asides.ts). */
  warn(text: string): void;
}

/** How many characters of each answer the comparison shows at most. */
const MAX_ANSWER = 3000;
const SIDES = ['without', 'with'] as const;
type Side = (typeof SIDES)[number];

interface QueuedCommand {
  kind: 'compare' | 'rule';
  /** No number given: the latest note from this thread. */
  id: number | undefined;
}

/**
 * Note commands that have to queue: comparing and writing a rule both need a session and count as turns like ordinary
 * commands.
 */
export function queuedCommand(text: string): QueuedCommand | undefined {
  const t = text.trim();
  const m = /^\/note\s+(compare|rule)\s+(\d+)$/i.exec(t);
  if (m) return { kind: m[1]?.toLowerCase() as QueuedCommand['kind'], id: Number(m[2]) };
  const r =
    /^(?:(?:把(?:这条笔记|笔记\s*(\d+)))?写成团队规则|(?:make|turn) (?:this note|note (\d+)) (?:in)?to a team rule)[。.!！]?$/i.exec(
      t,
    );
  return r ? { kind: 'rule', id: r[1] ? Number(r[1]) : undefined } : undefined;
}

const asFile = (n: SessionNote): TextFile => ({ path: n.file, content: n.content });

const tempKey = (turn: Turn, side: Side) =>
  createHash('sha256').update(`compare:${turn.sessionKey}:${turn.id}:${side}`).digest('hex').slice(0, 12);

export class TopicNotes {
  readonly #o: TopicNotesOptions;
  readonly #store: TopicNoteStore;
  /** Threads that were told "notes are not kept in this group"; it is only said once. */
  readonly #told = new Set<string>();

  constructor(o: TopicNotesOptions) {
    this.#o = o;
    this.#store = new TopicNoteStore(o.db);
  }

  #scope = (turn: Turn) => this.#o.scope(turn);

  /**
   * What the agent has to do in this turn. An ordinary command returns text as it is; a comparison is done here and
   * returns undefined.
   */
  async command(turn: Turn, text: string, out: TurnOutput): Promise<string | undefined> {
    const c = queuedCommand(turn.prompt);
    if (!c) return text;
    const id = c.id ?? this.#store.get(turn.threadKey)?.lastNote;
    if (id === undefined) {
      out.answer(
        tr`This thread has no notes. Send /notes to see the numbers, then send "turn note 3 into a team rule".`,
      );
      return undefined;
    }
    // If it was compared before and the note has not changed since, the rule uses that result and nothing is run again.
    const saved = c.kind === 'rule' ? await this.#o.book.comparison(id, this.#scope(turn)) : undefined;
    const comparison = saved ?? (await this.#compare(turn, id, out));
    if (c.kind === 'compare') {
      out.answer(comparison);
      return undefined;
    }
    const prompt = await this.#o.book.rulePrompt(id, this.#scope(turn), turn.commander, comparison);
    if (prompt === undefined) out.answer(comparison);
    else out.fold({ title: tr`Comparison with and without this note`, lines: comparison.split('\n') });
    return prompt;
  }

  /**
   * The content is put together in the thread's first turn and stays the same afterwards; when someone else speaks, the
   * personal layer becomes theirs. The index is given every turn, and Claude Code reloads it when it changes.
   */
  async open(
    turn: Turn,
    resumed: boolean,
    prompt: string,
    out: TurnOutput,
  ): Promise<Pick<TurnRequest, 'prompt' | 'workspace' | 'memory'>> {
    const { book, log } = this.#o;
    let state = this.#store.get(turn.threadKey);
    // A thread that started before the Harness repository was connected goes on as it was.
    if (!state && resumed) return { prompt };
    if (!state) {
      const s = await book.open(this.#scope(turn));
      if (s.problem) {
        log(tr`Cannot connect to the Harness repository: ${s.problem}`);
        out.warn(tr`Could not get the latest team rules and notes; using the version from the last sync.`);
      }
      this.#store.open(turn.threadKey, s.workspace, s.notes, prompt);
      state = this.#store.get(turn.threadKey) as TopicNoteState;
    }
    const { workspace } = state;
    const who = `${turn.commander.channel}:${turn.commander.id}`;
    if (state.personalOf === who) return { prompt, workspace, memory: { index: await book.index(state.notes) } };
    const mine = await book.personal(turn.commander);
    const notes = [...state.notes.filter((n) => !n.file.startsWith('personal/')), ...mine];
    this.#store.setPersonal(turn.threadKey, who, notes);
    return { prompt, workspace, memory: { index: await book.index(notes), personal: mine.map(asFile) } };
  }

  forget = (threadKey: string) => this.#store.forget(threadKey);

  /** Which notes were used and who taught them, at the end of the card. */
  credit(turn: Turn, read: string[]): string | undefined {
    const ids = (this.#store.get(turn.threadKey)?.notes ?? [])
      .filter((n) => read.includes(n.file))
      .flatMap((n) => n.id ?? []);
    return this.#o.book.signature(ids);
  }

  /** A turn has ended: collects what changed in the note directory and returns what to announce. */
  async harvest(turn: Turn, files: TextFile[], names: string[], out: TurnOutput): Promise<CardPanel[]> {
    const s = this.#store.get(turn.threadKey);
    if (!s) return [];
    const r = await this.#o.book.harvest({
      scope: this.#scope(turn),
      private: !!turn.thread.private,
      by: turn.commander,
      question: s.question,
      before: s.notes,
      files,
      names,
    });
    const old = new Set(s.notes.map((n) => `${n.id}\n${n.content}`));
    const last = r.notes.findLast((n) => n.id !== undefined && !old.has(`${n.id}\n${n.content}`))?.id;
    this.#store.setNotes(turn.threadKey, r.notes, last);
    if (r.problem) {
      this.#o.log(tr`Cannot save the notes: ${r.problem}`);
      // When the agent answers "noted", it has not been pushed yet; writing it as a fact lets the front read it as
      // well.
      out.warn(
        tr`The note was not saved: the Harness repository cannot be written right now. This is retried the next time the bot is mentioned in this thread.`,
      );
    }
    return r.news;
  }

  /**
   * A group that can read sensitive repositories uses notes as usual but does not add any (D-60): all notes are on one
   * branch, and whoever can clone it sees them all.
   */
  skipHarvest(turn: Turn, files: TextFile[], out: TurnOutput): CardPanel[] {
    const known = this.#store.get(turn.threadKey)?.notes ?? [];
    const wrote = files.some(
      (f) => f.path !== 'MEMORY.md' && !known.some((n) => n.file === f.path && n.content === f.content),
    );
    if (!wrote || this.#told.has(turn.threadKey)) return [];
    this.#told.add(turn.threadKey);
    out.warn(
      tr`The note was not saved: this group can read sensitive repositories, and notes are not kept there so that nothing leaks.`,
    );
    return [];
  }

  /** What this turn wrote is not taken in, now or after a later turn of the thread. */
  leaveOut(turn: Turn, files: TextFile[]) {
    const known = this.#store.get(turn.threadKey)?.notes;
    if (!known) return;
    const now = new Map(known.map((n) => [n.file, n]));
    for (const { path: file, content } of files)
      if (file !== 'MEMORY.md') now.set(file, { ...now.get(file), file, content });
    this.#store.setNotes(turn.threadKey, [...now.values()], undefined);
  }

  /** If the service is killed midway, the temporary sessions of a comparison are left behind. */
  async discardTemp(turn: Turn) {
    if (!queuedCommand(turn.prompt)) return;
    for (const side of SIDES) await this.#o.bots.cleaner(turn).discard(tempKey(turn, side));
  }

  /**
   * Runs the original question once each way, differing only in this note; both are read-only and start from the same
   * working directory as the thread did. Returns the comparison for people to read.
   */
  async #compare(turn: Turn, id: number, out: TurnOutput): Promise<string> {
    const executor = this.#o.bots.of(turn);
    if (!executor.canReadOnly) {
      return tr`Notes cannot be compared in direct mode: without the gateway's restrictions, running the original task again could really change things.`;
    }
    const c = await this.#o.book.compare(id, this.#scope(turn));
    if (typeof c === 'string') return c;
    out.now(tr`Comparing note "${c.title}": answering the original question without it and with it`);
    const base = { turnId: turn.id, commander: turn.commander, prompt: c.question, repos: await this.#o.repos(turn) };
    const [without, withIt] = await Promise.all(
      SIDES.map((side) => this.#answer(executor, tempKey(turn, side), base, c[side])),
    );
    if (!without || !withIt) return tr`The comparison of note ${id} could not be completed.`;
    const text = [
      tr`Comparison of note ${id} "${c.title}" (same question; only this note differs)`,
      '',
      tr`[Without the note] ${without.requests} model ${plural(without.requests, 'request')}`,
      without.text,
      '',
      tr`[With the note] ${withIt.requests} model ${plural(withIt.requests, 'request')}; ${withIt.read.includes(c.file) ? tr`the note was read` : tr`the note was not opened (its summary in the index is visible)`}`,
      withIt.text,
      '',
      tr`Decide from the comparison: send /note rule ${id} to write it into the team rules, or /note off ${id} to disable it.`,
    ].join('\n');
    if (without.ok && withIt.ok) this.#o.book.saveComparison(id, text);
    return text;
  }

  async #answer(
    executor: Executor,
    sessionKey: string,
    base: Omit<TurnRequest, 'sessionKey'>,
    content: ComparisonSide,
  ) {
    const replies: string[] = [];
    let read: string[] = [];
    let error: string | undefined;
    let requests = 0;
    try {
      const { workspace, notes } = content;
      const memory = { index: await this.#o.book.index(notes), personal: [] };
      const request = { ...base, sessionKey, workspace, memory, readOnly: true };
      for await (const ev of executor.runTurn(request)) {
        if (ev.type === 'reply') {
          replies.push(ev.text);
          read = ev.notesRead;
        } else if (ev.type === 'ended' && ev.outcome === 'error') error = ev.said ?? ev.error;
      }
    } finally {
      requests = this.#o.requests(sessionKey);
      await executor.discard(sessionKey);
    }
    const all = replies.join('\n\n') || tr`(no answer)`;
    const clipped =
      all.length > MAX_ANSWER
        ? tr`${all.slice(0, MAX_ANSWER)}… (${all.length - MAX_ANSWER} more characters left out)`
        : all;
    const text = error ? tr`${clipped}\n(error: ${error})` : clipped;
    return { text, read, ok: !error && replies.length > 0, requests };
  }
}
