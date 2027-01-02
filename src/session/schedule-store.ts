// Scheduled tasks and each of their runs (D-101): what to do, when next, and which runs there were. The admin console
// reads the same table from another process;
// to change something it only records a request (schedule-wishes.ts) and the service does it: if both changed a row at
// once, one change would be lost.
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, JobRef, ResourceRef, ThreadRef, TurnModel } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { triggerOf, type When } from './schedule-time.ts';
import { ScheduleWishes } from './schedule-wishes.ts';
import { addColumns, atomic } from './schema.ts';

/**
 * What the requester confirmed, exactly as on the card (INV-15). version goes up with every draft: clicking an old card
 * cannot confirm new content.
 */
export interface Spec {
  version: number;
  /**
   * In which revision the instructions and the resources to write were settled: access is granted to that revision, so
   * a change needs a new approval (D-103).
   */
  rev: number;
  title: string;
  /** What to do. */
  what: string;
  when: When;
  /** Only speaks when there is something new. */
  quiet: boolean;
  /** Which resources to write to. What it can read goes by the chat and is not listed. */
  writes: ResourceRef[];
  /** On which of the requester's computers it works (D-134); missing if on the service's own machine. */
  computer?: { id: string; name: string } | undefined;
}

/** One waiting for the requester to confirm. */
export interface Draft extends Spec {
  at: number;
}

/**
 * draft: never confirmed; asking: waiting for an admin to grant access; active: runs on time or on a message; paused: does not run, why
 * has the reason;
 * ended: a one-time task that has run; deleted: gone, the record stays for the admin console.
 */
export type ScheduleState = 'draft' | 'asking' | 'active' | 'paused' | 'ended' | 'deleted';

export interface Schedule {
  id: number;
  state: ScheduleState;
  /** When it runs next, in milliseconds; missing if it is not active or waits for messages. */
  nextAt?: number | undefined;
  owner: Identity;
  /** In which chat it was scheduled and by which bot; always the main chat. */
  home: ThreadRef;
  spec?: Spec;
  draft?: Draft | undefined;
  /** In which thread the confirmation card was sent and which one it is, to be replaced once handled. */
  card?: { thread: ThreadRef; ref: string } | undefined;
  /** Which team group it was moved to (D-101). */
  movedTo?: string | undefined;
  /** The bot that runs it: null means the first bot, a string one of the others; if missing, home.bot. */
  runBot?: string | null | undefined;
  /** After a private task got another bot, the private chat with the current one. */
  dm?: ThreadRef | undefined;
  /**
   * The model an admin chose for it in the admin console; without it, the bot's own (D-107). Only valid for the current
   * bot and removed when the bot changes.
   */
  model?: TurnModel | undefined;
  /** What an admin is being asked to grant: exactly what the card lists, no more. */
  asked?: ResourceRef[] | undefined;
  /** Why it is paused. */
  why?: string | undefined;
  /** The service paused it, not a person: listed among what admins have to handle. */
  auto?: boolean | undefined;
  /**
   * An admin paused it, or it was paused because they did not approve the write access, not the person who scheduled
   * it: an admin can resume it in the console (D-112).
   */
  byAdmin?: boolean | undefined;
  /** Runs once right after being approved or resumed. */
  runFirst?: boolean | undefined;
  /** When an early renewal of access was rejected: not asked again until it expires. */
  declinedAt?: number | undefined;
  /** Skip the next run. */
  skip?: boolean | undefined;
  /** How many failures in a row. */
  fails: number;
  /** It was already said that runs are skipped because the last one is waiting for someone. */
  toldBusy?: boolean | undefined;
  createdAt: number;
}

/**
 * running includes queued and waiting for a result by itself; waiting: for an answer or approval; quiet: nothing new;
 * missed: not run in time; skipped: did not run.
 */
export type RunState = 'running' | 'waiting' | 'done' | 'quiet' | 'failed' | 'stopped' | 'missed' | 'skipped';

export interface Run {
  id: number;
  scheduleId: number;
  plannedAt: number;
  state: RunState;
  /**
   * Which revision (rev in Spec) it started with: the access granted to the task goes by it, so changing the content
   * midway does not bring in new access.
   */
  rev: number;
  /** Which computer this run works on, whatever the scheduled task is changed to later. */
  computer?: string | undefined;
  /** Which main chat it runs in. */
  main: ThreadRef;
  /** The thread, opened only when there is something to say, and the line in the main chat. */
  topic: ThreadRef | undefined;
  ref: string | undefined;
  /** What that line says now. */
  shown: string | undefined;
  /** The first turn of this run. */
  turnId: number | undefined;
  /** The first line of the conclusion, or why it did not run or failed. */
  note: string;
  /** The team group was unavailable, so this run went back to the original chat. */
  fallback?: boolean | undefined;
  startedAt: number;
  endedAt: number | undefined;
}

/**
 * Whom access is granted to: the task and the revision of its content. An approval for old content that comes later
 * cannot be used by new content.
 */
export const jobOf = (s: Schedule, { rev, title }: Pick<Spec, 'rev' | 'title'>): JobRef => ({
  ...{ id: `${s.id}.${rev}`, title },
});

/** Why it cannot run once right now; undefined if it can. */
export function whyNoRun(s: Schedule, busy: boolean): string | undefined {
  if (!s.spec) return tr`This scheduled task has not been confirmed yet`;
  if (s.state === 'asking') return tr`It is still waiting for an admin to approve write access`;
  if (triggerOf(s.spec.when)) return tr`It runs when a matching message is posted, and there is none to work on now`;
  if (busy) return tr`It is running. Wait for this run to finish`;
  return s.runFirst ? tr`It is about to run; no need to click again` : undefined;
}
/**
 * If a person paused it, they do not want it to run in their name any more, so an admin cannot run it for them; one the
 * service paused can be run (D-107).
 */
export const whyNoRunFor = (s: Schedule, busy: boolean): string | undefined =>
  s.state === 'paused' && !s.auto
    ? tr`It was paused by a person and can only run after being resumed`
    : (onlyOwner(s) ?? whyNoRun(s, busy));

/**
 * One that works on a member's computer acts there as them, so an admin can only pause or delete it (D-134): running it
 * or changing what runs it and who sees the result is up to the owner. undefined for the others.
 */
export const onlyOwner = (s: Schedule): string | undefined =>
  s.spec?.computer || s.draft?.computer
    ? tr`It works on the computer of ${s.owner.name}, so only they can run or change it; an admin can pause or delete it`
    : undefined;

/**
 * The service paused it and someone has to look at it; not counting those where an admin did not approve the write
 * access (D-112).
 */
export const autoPaused = (s: Schedule): boolean => s.state === 'paused' && !!s.auto && !s.byAdmin;

/**
 * If the person who scheduled it paused it, they do not want it to run in their name, so only they can resume it; an
 * admin can resume the others in the console (D-112).
 */
export const adminMayResume = (s: Schedule): boolean =>
  s.state === 'paused' && !!(s.auto || s.byAdmin) && !onlyOwner(s);

type Row = Record<string, string | number | null>;
const parse = <T>(v: string | number | null | undefined) => (v ? (JSON.parse(String(v)) as T) : undefined);
export const RUNNING: RunState[] = ['running', 'waiting'];
/**
 * The number of the thread, which is the message id of the line in the main chat (the last part of ref). It is looked
 * up for every message, and only an expression identical to the index can use it.
 */
const TOPIC = `json_extract(topic_json, '$.thread')`;
const MESSAGE = `replace(ref, rtrim(ref, replace(ref, ':', '')), '')`;

export class ScheduleStore extends ScheduleWishes {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    super(db);
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, state TEXT NOT NULL, next_at INTEGER, owner TEXT NOT NULL, body_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schedule_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id INTEGER NOT NULL, planned_at INTEGER NOT NULL, state TEXT NOT NULL,
      main_json TEXT NOT NULL, topic_json TEXT, ref TEXT, shown TEXT, turn_id INTEGER, note TEXT NOT NULL DEFAULT '',
      started_at INTEGER NOT NULL, ended_at INTEGER,
      UNIQUE (schedule_id, planned_at)
    );
    CREATE INDEX IF NOT EXISTS schedule_runs_by_turn ON schedule_runs (turn_id);
    CREATE INDEX IF NOT EXISTS schedule_runs_by_topic ON schedule_runs (${TOPIC});
    CREATE INDEX IF NOT EXISTS schedule_runs_by_message ON schedule_runs (${MESSAGE});
    CREATE TABLE IF NOT EXISTS schedule_hall (one INTEGER PRIMARY KEY CHECK (one = 1), space TEXT NOT NULL)`);
    addColumns(db, 'schedule_runs', { rev: 'INTEGER NOT NULL DEFAULT 0', fallback: 'INTEGER NOT NULL DEFAULT 0' });
    addColumns(db, 'schedule_runs', { computer: 'TEXT' });
  }

  atomic = <T>(work: () => T): T => atomic(this.#db, work);

  add(s: Omit<Schedule, 'id'>): Schedule {
    const r = this.#db
      .prepare('INSERT INTO schedules (state, next_at, owner, body_json) VALUES (?, ?, ?, ?)')
      .run(s.state, s.nextAt ?? null, `${s.owner.channel}:${s.owner.id}`, JSON.stringify(s));
    return { ...s, id: Number(r.lastInsertRowid) };
  }

  get(id: number): Schedule | undefined {
    return this.#schedules('id = ?', id)[0];
  }

  /** Changes some fields and returns the result; undefined removes one. */
  set(id: number, change: Partial<Omit<Schedule, 'id'>>): Schedule {
    const s = { ...(this.get(id) as Schedule), ...change };
    this.#db
      .prepare('UPDATE schedules SET state = ?, next_at = ?, body_json = ? WHERE id = ?')
      .run(s.state, s.nextAt ?? null, JSON.stringify(s), id);
    return s;
  }

  /** Those not deleted, oldest first. */
  all = (): Schedule[] => this.#schedules(`state != 'deleted'`);
  due = (now: number): Schedule[] => this.#schedules(`state = 'active' AND next_at <= ?`, now);
  of = (owner: string): Schedule[] => this.#schedules(`state != 'deleted' AND owner = ?`, owner);

  /** Records a run; returns undefined if there is one for the same planned time, so a restart does not repeat it. */
  begin(
    r: Pick<Run, 'scheduleId' | 'plannedAt' | 'state' | 'main' | 'rev' | 'computer'> & {
      note?: string;
      fallback?: boolean;
    },
  ): number | undefined {
    const now = Date.now();
    const ended = RUNNING.includes(r.state) ? null : now;
    const got = this.#db
      .prepare(
        `INSERT OR IGNORE INTO schedule_runs (schedule_id, planned_at, state, main_json, rev, note, fallback, computer, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.scheduleId,
        r.plannedAt,
        r.state,
        JSON.stringify(r.main),
        r.rev,
        r.note ?? '',
        Number(!!r.fallback),
        r.computer ?? null,
        now,
        ended,
      );
    return got.changes ? Number(got.lastInsertRowid) : undefined;
  }

  run = (id: number): Run | undefined => this.#runs('id = ?', id)[0];
  runOf = (turnId: number): Run | undefined => this.#runs('turn_id = ?', turnId)[0];
  /** The scheduled task of every turn that started a run. */
  byTurn(): Map<number, number> {
    const rows = this.#db.prepare('SELECT turn_id, schedule_id FROM schedule_runs WHERE turn_id IS NOT NULL').all();
    return new Map(rows.map((r) => [Number(r.turn_id), Number(r.schedule_id)]));
  }
  /** Newest first. */
  runs = (scheduleId: number, limit = 50): Run[] =>
    this.#runs(`schedule_id = ? ORDER BY planned_at DESC, id DESC LIMIT ${limit}`, scheduleId);
  /** The run that has no result yet. */
  current = (scheduleId: number): Run | undefined =>
    this.#runs(`schedule_id = ? AND state IN ('running', 'waiting') ORDER BY id DESC LIMIT 1`, scheduleId)[0];
  /**
   * The latest one that really ran; before: only earlier than that one, states: only with these results. Any number of
   * skipped or missed ones does not matter.
   */
  ran = (scheduleId: number, before = Number.MAX_SAFE_INTEGER, states: RunState[] = []): Run | undefined => {
    const only = states.length ? `AND state IN (${states.map((x) => `'${x}'`).join(', ')})` : '';
    const where = `schedule_id = ? AND turn_id IS NOT NULL AND id < ? ${only} ORDER BY id DESC LIMIT 1`;
    return this.#runs(where, scheduleId, before)[0];
  };

  /** When the runs since then really started. */
  started = (scheduleId: number, since: number): number[] =>
    this.#runs('schedule_id = ? AND started_at >= ? AND turn_id IS NOT NULL', scheduleId, since).map(
      (r) => r.startedAt,
    );

  /** Which run a thread in the chat is. */
  at({ space, thread, bot }: ThreadRef): Run | undefined {
    return this.#runs(
      `${TOPIC} = ? AND json_extract(topic_json, '$.space') = ?
       AND COALESCE(json_extract(topic_json, '$.bot'), '') = ?`,
      ...[thread, space, bot ?? ''],
    )[0];
  }

  /** Which run's line a message in the main chat is (ref is the message id, or ends with it). */
  byMessage = (message: string): Run | undefined => this.#runs(`${MESSAGE} = ?`, message)[0];

  setRun(id: number, c: Partial<Pick<Run, 'state' | 'topic' | 'ref' | 'shown' | 'turnId' | 'note' | 'endedAt'>>) {
    const r = { ...(this.run(id) as Run), ...c };
    this.#db
      .prepare(
        `UPDATE schedule_runs SET state = ?, topic_json = ?, ref = ?, shown = ?, turn_id = ?, note = ?, ended_at = ? WHERE id = ?`,
      )
      .run(
        ...[r.state, r.topic ? JSON.stringify(r.topic) : null, r.ref ?? null, r.shown ?? null],
        ...[r.turnId ?? null, r.note, r.endedAt ?? null, id],
      );
  }

  /** The team group, one for the whole team; an admin chooses it in the admin console. */
  hall(): string | undefined {
    const r = this.#db.prepare('SELECT space FROM schedule_hall').get();
    return r && String(r.space);
  }

  setHall(space: string) {
    this.#db.prepare('INSERT OR REPLACE INTO schedule_hall VALUES (1, ?)').run(space);
  }

  #schedules(where: string, ...params: (string | number)[]): Schedule[] {
    const rows = this.#db.prepare(`SELECT * FROM schedules WHERE ${where} ORDER BY id`).all(...params) as Row[];
    return rows.map((r) => ({ ...(parse<Schedule>(r.body_json) as Schedule), id: Number(r.id) }));
  }

  #runs(where: string, ...params: (string | number)[]): Run[] {
    const rows = this.#db.prepare(`SELECT * FROM schedule_runs WHERE ${where}`).all(...params) as Row[];
    return rows.map((r) => ({
      ...{ id: Number(r.id), scheduleId: Number(r.schedule_id), plannedAt: Number(r.planned_at) },
      ...{ state: r.state as RunState, main: parse<ThreadRef>(r.main_json) as ThreadRef },
      ...{ rev: Number(r.rev), topic: parse<ThreadRef>(r.topic_json) },
      ref: r.ref === null ? undefined : String(r.ref),
      shown: r.shown === null ? undefined : String(r.shown),
      turnId: r.turn_id === null ? undefined : Number(r.turn_id),
      note: String(r.note),
      ...(r.fallback ? { fallback: true } : {}),
      ...(r.computer ? { computer: String(r.computer) } : {}),
      startedAt: Number(r.started_at),
      endedAt: r.ended_at === null ? undefined : Number(r.ended_at),
    }));
  }
}
