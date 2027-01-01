// The session layer's own tables: which session a thread belongs to, and a record of every turn.
// The queue is the rows of the table of turns with the state pending: commands are stored synchronously in the
// adapter's callback and survive a restart.
import type { DatabaseSync } from 'node:sqlite';
import type { Attachment, Identity, SessionRepo, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Brief, Extras, Topic, Turn, TurnStatus } from './records.ts';
import { migrate, prepared } from './schema.ts';
import { sessionKeyOf } from './thread-key.ts';
import { ANSWER, ASKED, AUTOMATIC, ENDED, FORWARD, RESTART, RETRY, TASK } from './turn-kinds.ts';

export type { Brief, Topic, Turn, TurnStatus } from './records.ts';
export { botOfKey, threadKeyOf } from './thread-key.ts';

/**
 * First come, first served. Those that continue after a restart are at the front anyway and do not go behind others; a
 * task's notices to the front come after what people say (D-69).
 */
const ORDER = `t.message_id LIKE '${RESTART}%' DESC, t.message_id LIKE '${ASKED}%' OR t.message_id LIKE '${ENDED}%', t.id`;
export const PAUSED = tr`The service was stopped`;
export const like = (kinds: string[], table = '') => kinds.map((k) => `${table}message_id LIKE '${k}%'`).join(' OR ');

export class SessionStore {
  readonly #db: DatabaseSync;
  readonly #prepared: ReturnType<typeof prepared>;

  constructor(db: DatabaseSync) {
    this.#db = db;
    migrate(db);
    this.#prepared = prepared(db);
  }

  /**
   * Stores a command and queues it. The same message delivered again (Feishu repeats them) counts only once; undefined
   * means it is a repeat.
   */
  enqueue(
    threadKey: string,
    messageId: string,
    thread: ThreadRef,
    commander: Identity,
    prompt: string,
    { replyId, attachments = [], brief }: Extras = {},
  ): number | undefined {
    this.#db
      .prepare('INSERT OR IGNORE INTO topics (thread_key, session_key) VALUES (?, ?)')
      .run(threadKey, sessionKeyOf(threadKey));
    const r = this.#db
      .prepare(
        `INSERT OR IGNORE INTO turns (thread_key, message_id, thread_json, commander_json, prompt, reply_id,
                                      attachments_json, brief_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      )
      .run(
        ...[threadKey, messageId, JSON.stringify(thread), JSON.stringify(commander), prompt, replyId ?? null],
        attachments.length ? JSON.stringify(attachments) : null,
        brief ? JSON.stringify(brief) : null,
      );
    return r.changes ? Number(r.lastInsertRowid) : undefined;
  }

  topic(threadKey: string): Topic | undefined {
    const r = this.#db.prepare('SELECT * FROM topics WHERE thread_key = ?').get(threadKey) as
      | Record<string, string | null>
      | undefined;
    return r
      ? {
          threadKey: String(r.thread_key),
          sessionKey: String(r.session_key),
          agentSessionId: r.claude_session_id ?? undefined,
          agent: r.agent ?? 'claude-code',
          supplement: r.supplement_json ? (JSON.parse(r.supplement_json) as Topic['supplement']) : undefined,
          repos: r.repos_json ? (JSON.parse(r.repos_json) as SessionRepo[]) : undefined,
          ...{ recycled: !!r.recycled_at, basis: r.basis ?? undefined, historyCursor: r.history_cursor ?? undefined },
          since: Date.parse(String(r.renewed_at ?? r.created_at)),
        }
      : undefined;
  }

  setAgentSession(threadKey: string, agent: string, id: string) {
    this.#db
      .prepare('UPDATE topics SET claude_session_id = ?, agent = ? WHERE thread_key = ?')
      .run(id, agent, threadKey);
  }

  /**
   * Starts a new session and returns the old session id: conversation, working directory and history position all start
   * over (D-69).
   */
  renew(threadKey: string, basis: string): string | undefined {
    const old = this.topic(threadKey);
    const at = new Date().toISOString();
    this.#db
      .prepare(
        `UPDATE topics SET session_key = ?, claude_session_id = NULL, agent = NULL, history_cursor = NULL, repos_json = NULL,
           recycled_at = NULL, files = NULL, supplement_json = NULL, basis = ?, renewed_at = ? WHERE thread_key = ?`,
      )
      .run(sessionKeyOf(`${threadKey}${at}`), basis, at, threadKey);
    return old?.sessionKey;
  }

  /** What the agent was given: how far the history was read (undefined leaves it), and the group's instructions. */
  setGiven(threadKey: string, cursor: string | undefined, supplement: Topic['supplement']) {
    const sql = `UPDATE topics SET history_cursor = COALESCE(?, history_cursor), supplement_json = ? WHERE thread_key = ?`;
    this.#db.prepare(sql).run(cursor ?? null, JSON.stringify({ ...supplement, at: Date.now() }), threadKey);
  }

  setRepos(threadKey: string, repos: SessionRepo[]) {
    this.#db.prepare('UPDATE topics SET repos_json = ? WHERE thread_key = ?').run(JSON.stringify(repos), threadKey);
  }

  /**
   * The thread's files: kept means they may still be there, expired that they were deleted; neither means there are
   * none.
   */
  files(threadKey: string): 'kept' | 'expired' | undefined {
    const r = this.#db.prepare('SELECT files FROM topics WHERE thread_key = ?').get(threadKey);
    return (r?.files ?? undefined) as 'kept' | 'expired' | undefined;
  }

  setFiles(threadKey: string, files: 'kept' | 'expired' | null) {
    this.#db.prepare('UPDATE topics SET files = ? WHERE thread_key = ?').run(files, threadKey);
  }

  /** Threads that may have files left but had no new turn since before and are not waiting for anything. */
  staleFiles(before: Date): { threadKey: string; sessionKey: string }[] {
    const rows = this.#db
      .prepare(
        `SELECT thread_key, session_key FROM topics p WHERE files = 'kept' AND NOT EXISTS (
           SELECT 1 FROM turns t WHERE t.thread_key = p.thread_key AND (
             t.status IN ('pending', 'running', 'held') OR COALESCE(t.ended_at, t.created_at) > ?))`,
      )
      .all(before.toISOString());
    return rows.map((r) => ({ threadKey: String(r.thread_key), sessionKey: String(r.session_key) }));
  }

  /** Threads without any turn since before, not waiting for anything, and not recycled yet. */
  idle(before: Date): { threadKey: string; sessionKey: string }[] {
    const rows = this.#db
      .prepare(
        `SELECT thread_key, session_key FROM topics p WHERE recycled_at IS NULL AND created_at < ?1 AND NOT EXISTS (
           SELECT 1 FROM turns t WHERE t.thread_key = p.thread_key
             AND (t.status IN ('pending', 'running') OR COALESCE(t.ended_at, t.created_at) >= ?1))
         AND thread_key NOT IN (SELECT thread_key FROM waits WHERE status = 'waiting' AND job_json IS NOT NULL)`,
      )
      .all(before.toISOString()) as Record<string, string>[];
    return rows.map((r) => ({ threadKey: String(r.thread_key), sessionKey: String(r.session_key) }));
  }

  /** Recycled: the next turn fetches the repositories again. An empty at means it is in use again. */
  setRecycled(threadKey: string, at: Date | undefined) {
    const repos = at ? ', repos_json = NULL' : '';
    this.#db
      .prepare(`UPDATE topics SET recycled_at = ?${repos} WHERE thread_key = ?`)
      .run(at?.toISOString() ?? null, threadKey);
  }

  turn(id: number): Turn | undefined {
    return this.#turns('WHERE t.id = ?', id)[0];
  }

  /** Which request the notice is that tells the front the result of this turn. */
  toldBy = (turnId: number) => this.#turns('WHERE t.message_id = ?', `${ENDED}${turnId}`)[0]?.id;

  nextPending(threadKey: string): Turn | undefined {
    return this.pending(threadKey)[0];
  }

  /** Continues the previous turn: the same thread, the same person, the same card. */
  follow(turn: Turn, messageId: string, prompt: string) {
    const { threadKey, thread, commander, replyId, attachments, brief } = turn;
    return this.enqueue(threadKey, messageId, thread, commander, prompt, { replyId, attachments, brief });
  }

  /** What is queued in a thread, in the order of its turn. Those whose time has not come are not included (delay). */
  pending(threadKey: string): Turn[] {
    return this.#turns(
      `WHERE t.thread_key = ? AND t.status = 'pending' AND t.not_before IS NULL ORDER BY ${ORDER}`,
      threadKey,
    );
  }

  /**
   * Puts this queued turn aside until the caller releases it at or after at; an empty at releases it. account: it is
   * waiting for the account's quota and can be released early when the account is switched.
   */
  delay(id: number, at: number | undefined, account = false) {
    const sql = 'UPDATE turns SET not_before = ?, waits_account = ? WHERE id = ?';
    this.#db.prepare(sql).run(at ?? null, Number(account), id);
  }

  /** Those put aside, and until when. */
  delayed(): { turn: Turn; at: number; account: boolean }[] {
    const sql = `SELECT id, not_before, waits_account FROM turns WHERE status = 'pending' AND not_before IS NOT NULL ORDER BY id`;
    return this.#db
      .prepare(sql)
      .all()
      .flatMap((r) => {
        const turn = this.turn(Number(r.id));
        return turn ? [{ turn, at: Number(r.not_before), account: !!r.waits_account }] : [];
      });
  }

  /** The addition became part of the running request. */
  join(id: number, replyId: number) {
    this.#db.prepare('UPDATE turns SET reply_id = ? WHERE id = ?').run(replyId, id);
    this.setStatus(id, 'joined');
  }

  /** How many turns of these kinds started by themselves since a person last spoke (D-70, D-69). */
  countSinceHuman(threadKey: string, ...kinds: string[]): number {
    const r = this.#db
      .prepare(
        `SELECT count(*) AS n FROM turns WHERE thread_key = ?1 AND (${like(kinds)}) AND id > (
           SELECT COALESCE(max(id), 0) FROM turns WHERE thread_key = ?1 AND NOT (${like(AUTOMATIC)}))`,
      )
      .get(threadKey);
    return Number(r?.n);
  }

  /** Whether this request has turns of these kinds; additions that joined it count too. */
  includes(replyId: number, kinds: string[]): boolean {
    const where = `(id = ?1 OR reply_id = ?1) AND (${like(kinds)})`;
    return !!this.#db.prepare(`SELECT 1 FROM turns WHERE ${where}`).get(replyId);
  }

  /**
   * The last turn in which the front handed words to this request; if nobody did (another task started it), the closest
   * one before it.
   */
  relayed(threadKey: string, replyId: number): Turn | undefined {
    const mine = '(t.id = ?2 OR t.reply_id = ?2)';
    const where = `WHERE t.thread_key = ?1 AND (${like([TASK, FORWARD], 't.')}) AND (${mine} OR t.id < ?2)`;
    return this.#turns(`${where} ORDER BY ${mine} DESC, t.id DESC LIMIT 1`, threadKey, replyId)[0];
  }

  /** The last thing a person said in the thread, including what joined a running turn; missing if nobody has spoken. */
  lastSaid(threadKey: string): Turn | undefined {
    const where = `WHERE t.thread_key = ? AND NOT (${like(AUTOMATIC, 't.')})`;
    return this.#turns(`${where} ORDER BY t.id DESC LIMIT 1`, threadKey)[0];
  }

  /**
   * Nobody has spoken in this request from beginning to end; it started by itself (D-69: another task sent a message).
   */
  unasked(replyId: number): boolean {
    const where = `(id = ?1 OR reply_id = ?1) AND NOT (${like(AUTOMATIC)})`;
    return !this.#db.prepare(`SELECT 1 FROM turns WHERE ${where}`).get(replyId);
  }

  /**
   * What people said in their own words, the latest max, oldest first. except: which kinds do not count; by default
   * those from clicking a button.
   */
  words(threadKey: string, max: number, except = [RETRY, ANSWER]): Turn[] {
    const where = `WHERE t.thread_key = ? AND NOT (${like([...AUTOMATIC, ...except], 't.')})`;
    return this.#turns(`${where} ORDER BY t.id DESC LIMIT ${max}`, threadKey).reverse();
  }

  /** The requests in which someone spoke, newest first. */
  asks(threadKey: string): number[] {
    const rows = this.#db
      .prepare(
        `SELECT DISTINCT COALESCE(reply_id, id) AS reply FROM turns
         WHERE thread_key = ? AND NOT (${like(AUTOMATIC)}) ORDER BY reply DESC`,
      )
      .all(threadKey);
    return rows.map((r) => Number(r.reply));
  }

  /**
   * When continuing the earlier conversation, only chat that was not given yet is included. If it connects to what was
   * given, there is no need to say there is more before it.
   */
  freshBrief({ id, threadKey, brief }: Turn): Brief {
    const { chat, earlier, ...rest } = brief;
    if (!chat) return brief;
    const past = this.#turns('WHERE t.thread_key = ? AND t.id < ? AND t.brief_json IS NOT NULL', threadKey, id);
    const known = new Set(past.flatMap((t) => (t.brief.chat ?? []).map((m) => m.id)));
    const fresh = chat.filter((m) => !known.has(m.id));
    return { ...rest, chat: fresh, ...(earlier && fresh.length === chat.length ? { earlier } : {}) };
  }

  /** The first turn of a thread. */
  first(threadKey: string): Turn | undefined {
    return this.#turns('WHERE t.thread_key = ? ORDER BY t.id LIMIT 1', threadKey)[0];
  }

  /** The last turn of a thread. */
  last(threadKey: string): Turn | undefined {
    return this.#turns(`WHERE t.thread_key = ? AND t.status != 'joined' ORDER BY t.id DESC LIMIT 1`, threadKey)[0];
  }

  /** The last turn of a request. */
  latest(replyId: number): Turn | undefined {
    const where = `WHERE (t.id = ?1 OR t.reply_id = ?1) AND t.status != 'joined'`;
    return this.#turns(`${where} ORDER BY t.id DESC LIMIT 1`, replyId)[0];
  }

  withStatus(status: TurnStatus): Turn[] {
    return this.#turns('WHERE t.status = ? ORDER BY t.id', status);
  }

  setStatus(id: number, status: TurnStatus, error?: string) {
    const col = status === 'running' ? 'started_at' : 'ended_at';
    this.#db
      .prepare(`UPDATE turns SET status = ?, error = ?, ${col} = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`)
      .run(status, error ?? null, id);
  }

  /**
   * Still running when the service was stopped normally: makes a note, so the next start knows it was not the task that
   * brought the service down.
   */
  pause() {
    this.#db.prepare(`UPDATE turns SET error = ? WHERE status = 'running'`).run(PAUSED);
  }

  #turns(where: string, ...params: (string | number)[]): Turn[] {
    const rows = this.#prepared(
      `SELECT t.id, t.thread_key, p.session_key, t.message_id, t.thread_json, t.commander_json, t.prompt, t.status, t.error,
              t.attachments_json, t.brief_json, COALESCE(t.reply_id, t.id) AS reply_id, t.created_at
       FROM turns t JOIN topics p ON p.thread_key = t.thread_key ${where}`,
    ).all(...params) as Record<string, string | number>[];
    return rows.map((r) => ({
      id: Number(r.id),
      threadKey: String(r.thread_key),
      sessionKey: String(r.session_key),
      thread: JSON.parse(String(r.thread_json)) as ThreadRef,
      commander: JSON.parse(String(r.commander_json)) as Identity,
      messageId: String(r.message_id),
      prompt: String(r.prompt),
      attachments: r.attachments_json ? (JSON.parse(String(r.attachments_json)) as Attachment[]) : [],
      brief: r.brief_json ? (JSON.parse(String(r.brief_json)) as Brief) : {},
      status: r.status as TurnStatus,
      replyId: Number(r.reply_id),
      createdAt: Date.parse(String(r.created_at)),
      paused: r.error === PAUSED,
    }));
  }
}
