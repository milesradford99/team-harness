// Looks up past turns for the web pages on the service's machine: read-only, and not part of managing sessions.
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, ThreadRef } from '../contracts/index.ts';
import { isFront } from './front.ts';
import { groupOf } from './origin.ts';
import type { PastTalk } from './records.ts';
import type { ReplyView, Wait } from './reply-view.ts';
import type { TurnStatus } from './store.ts';
import {
  ANSWER,
  ASKED,
  ENDED,
  FORWARD,
  PEER,
  PROXY,
  REDO,
  RESTART,
  RETRY,
  SCHEDULE,
  TASK,
  WAKE,
} from './turn-kinds.ts';

const KINDS = [REDO, RETRY, ANSWER, WAKE, RESTART, TASK, FORWARD, PROXY, PEER, SCHEDULE, ASKED, ENDED];

export interface PastTurn {
  id: number;
  threadKey: string;
  sessionKey: string;
  /** The agent's session id; missing if no turn has started yet. */
  agentSessionId: string | undefined;
  /** Earlier conversations of the thread, replaced by a new one (D-130). */
  past: PastTalk[];
  agent: string;
  /** `channel:group`. */
  group: string;
  /** Which bot; missing for the first one (D-88). */
  bot: string | undefined;
  /** In the main chat, handled by the front (D-69); otherwise in a thread. */
  front: boolean;
  /** How it started: one of those in turn-kinds.ts, without the colon; empty if someone said something. */
  origin: string;
  /** The number it relates to: for a task's notice, the turn of the task. */
  originId: number | undefined;
  /** Which request it belongs to: the number of that request's first turn. */
  replyId: number;
  commander: Identity;
  prompt: string;
  status: TurnStatus;
  error: string | undefined;
  createdAt: string;
  /** When it left the queue and really started. */
  startedAt: string | undefined;
  endedAt: string | undefined;
}

/** Which turns; all that are given have to match. Filters in the database, as there is no end to the history. */
export interface PastTurnQuery {
  id?: number;
  ids?: number[];
  sessionKey?: string;
  sessionKeys?: string[];
  status?: string[] | undefined;
  /** `channel:group`, as in PastTurn. */
  group?: string | undefined;
  /** `channel:id`. */
  person?: string | undefined;
  /** An empty string is the first bot. */
  bot?: string | undefined;
  /** Created after this moment, in milliseconds. */
  since?: number | undefined;
  /** In the prompt, whether written in capitals or not. */
  text?: string | undefined;
  /** Only the first turn of each thread. */
  first?: boolean;
  /** 50 if missing, -1 for all. */
  limit?: number;
}

const PERSON = `json_extract(t.commander_json, '$.channel') || ':' || json_extract(t.commander_json, '$.id')`;
/** The same as groupOf in origin.ts. */
const GROUP = `json_extract(t.commander_json, '$.channel') || ':' || iif(json_extract(t.thread_json, '$.private'), 'dm:', '')
  || json_extract(t.thread_json, '$.space')`;
const BOT = `COALESCE(json_extract(t.thread_json, '$.bot'), '')`;
const FROM = 'FROM turns t JOIN topics p ON p.thread_key = t.thread_key';
const inList = (column: string) => `${column} IN (SELECT value FROM json_each(?))`;

/** The conditions of a query and their values, cheap ones first. */
function matching(db: DatabaseSync, q: PastTurnQuery): { where: string; values: (string | number)[] } {
  const all: [string, string | number][] = [];
  if (q.id !== undefined) all.push(['t.id = ?', q.id]);
  if (q.ids) all.push([inList('t.id'), JSON.stringify(q.ids)]);
  if (q.sessionKey !== undefined) all.push(['p.session_key = ?', q.sessionKey]);
  if (q.sessionKeys) all.push([inList('p.session_key'), JSON.stringify(q.sessionKeys)]);
  if (q.status) all.push([inList('t.status'), JSON.stringify(q.status)]);
  if (q.since) all.push(['t.created_at > ?', new Date(q.since).toISOString()]);
  if (q.person) all.push([`${PERSON} = ?`, q.person]);
  if (q.group) all.push([`${GROUP} = ?`, q.group]);
  if (q.bot !== undefined) all.push([`${BOT} = ?`, q.bot]);
  if (q.text) {
    // The lower() of SQLite only knows English letters.
    db.function('th_lower', { deterministic: true }, (x) => String(x).toLowerCase());
    all.push(['instr(th_lower(t.prompt), ?) > 0', q.text.toLowerCase()]);
  }
  const where = all.map(([sql]) => sql);
  if (q.first) where.push('t.id = (SELECT min(id) FROM turns WHERE thread_key = t.thread_key)');
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', values: all.map(([, value]) => value) };
}

/** Newest first. */
export function pastTurns(db: DatabaseSync, q: PastTurnQuery = {}): PastTurn[] {
  const { where, values } = matching(db, q);
  // Not the context that came with a command: it is most of the table and not shown anywhere.
  const rows = db
    .prepare(
      `SELECT t.id, t.thread_key, t.message_id, t.thread_json, t.commander_json, t.prompt, t.status, t.error, t.reply_id,
         t.created_at, t.started_at, t.ended_at, p.session_key, p.claude_session_id, p.agent, p.past_json
       ${FROM} ${where} ORDER BY t.id DESC LIMIT ?`,
    )
    .all(...values, q.limit ?? 50) as Record<string, string | number | null>[];
  return rows.map((r) => {
    const from = KINDS.find((k) => String(r.message_id).startsWith(k));
    const commander = JSON.parse(String(r.commander_json)) as Identity;
    const thread = JSON.parse(String(r.thread_json)) as ThreadRef;
    return {
      id: Number(r.id),
      threadKey: String(r.thread_key),
      sessionKey: String(r.session_key),
      past: r.past_json ? JSON.parse(String(r.past_json)) : [],
      agentSessionId: r.claude_session_id === null ? undefined : String(r.claude_session_id),
      agent: String(r.agent ?? 'claude-code'),
      group: groupOf(commander.channel, thread),
      bot: thread.bot,
      front: isFront({ thread }),
      origin: from?.slice(0, -1) ?? '',
      originId: from ? Number.parseInt(String(r.message_id).slice(from.length), 10) || undefined : undefined,
      replyId: Number(r.reply_id ?? r.id),
      commander,
      prompt: String(r.prompt),
      status: r.status as TurnStatus,
      error: r.error === null ? undefined : String(r.error),
      createdAt: String(r.created_at),
      startedAt: r.started_at === null ? undefined : String(r.started_at),
      endedAt: r.ended_at === null ? undefined : String(r.ended_at),
    };
  });
}

/** The sessions with matching turns, the one with the latest match first. */
export function pastSessions(db: DatabaseSync, q: PastTurnQuery): string[] {
  const { where, values } = matching(db, q);
  const rows = db
    .prepare(`SELECT p.session_key ${FROM} ${where} GROUP BY p.session_key ORDER BY max(t.id) DESC`)
    .all(...values);
  return rows.map((r) => String(r.session_key));
}

export const countTurns = (db: DatabaseSync, q: PastTurnQuery): number => {
  const { where, values } = matching(db, q);
  return Number(db.prepare(`SELECT count(*) AS n ${FROM} ${where}`).get(...values)?.n);
};

/** How much a person used a bot in a group: the turns since a moment, and the latest one ever. */
export interface PastUse extends Pick<PastTurn, 'group' | 'bot'> {
  /** `channel:id`. */
  person: string;
  /** The name they had last. */
  name: string;
  count: number;
  last: string;
}

/** Everyone who ever gave a command, in which group and to which bot, the latest first. */
export function pastUse(db: DatabaseSync, since: number): PastUse[] {
  // With max() SQLite takes the other columns from the row that has the maximum.
  const rows = db
    .prepare(
      `SELECT ${PERSON} AS person, ${GROUP} AS place, ${BOT} AS bot, sum(created_at > ?) AS n, max(id), created_at,
         json_extract(commander_json, '$.name') AS name
       FROM turns t GROUP BY 1, 2, 3 ORDER BY max(id) DESC`,
    )
    .all(new Date(since).toISOString());
  return rows.map((r) => ({
    ...{ person: String(r.person), group: String(r.place), bot: String(r.bot) || undefined },
    ...{ name: String(r.name), count: Number(r.n), last: String(r.created_at) },
  }));
}

/**
 * In a data directory that was only tried from the terminal and has never run the service, the tables may not exist
 * yet.
 */
const has = (db: DatabaseSync, table: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);

/** A task started by the front (D-69). */
export interface PastTask {
  id: number;
  title: string;
  /** The status shown on its line in the main chat. */
  status: string;
  threadKey: string;
  sessionKey: string;
  /** Which main chat it was started from. */
  frontKey: string;
  frontSession: string | undefined;
}

export function pastTasks(db: DatabaseSync): PastTask[] {
  if (!has(db, 'tasks')) return [];
  const rows = db
    .prepare(
      `SELECT k.*, p.session_key, f.session_key AS front_session FROM tasks k
       JOIN topics p ON p.thread_key = k.thread_key LEFT JOIN topics f ON f.thread_key = k.front_key`,
    )
    .all();
  return rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    status: String(r.shown ?? ''),
    threadKey: String(r.thread_key),
    sessionKey: String(r.session_key),
    frontKey: String(r.front_key),
    frontSession: r.front_session === null ? undefined : String(r.front_session),
  }));
}

/** The last answer of a request that people saw; empty if there is no card or no answer. */
export function answerTo(db: DatabaseSync, replyId: number): string {
  const r = has(db, 'replies') && db.prepare('SELECT view_json FROM replies WHERE id = ?').get(replyId);
  return r ? (JSON.parse(String(r.view_json)) as ReplyView).answer : '';
}

/**
 * What someone has to do before a turn can start: enable the group (`open:`), authorize the member (`use:`), or have
 * the owner of the computer confirm (`use:computer:`).
 */
export function waitOf(db: DatabaseSync, turn: PastTurn): Wait | undefined {
  const r = has(db, 'replies') && db.prepare('SELECT view_json FROM replies WHERE id = ?').get(turn.replyId);
  return r ? (JSON.parse(String(r.view_json)) as ReplyView).waits[0] : undefined;
}

/**
 * For turns that failed, the reason shown on the card in one sentence, by number. Technical reasons are not here but in
 * the log and the task's details.
 */
export function whyNot(db: DatabaseSync, turns: PastTurn[]): Map<number, string> {
  const out = new Map<number, string>();
  if (!turns.length) return out;
  const shown = has(db, 'replies') ? db.prepare('SELECT view_json FROM replies WHERE id = ?') : undefined;
  const last = db.prepare('SELECT MAX(id) AS id FROM turns WHERE reply_id = ?');
  for (const t of turns) {
    // One that was refused: what was recorded is what was said then.
    if (t.status === 'rejected' && t.error) out.set(t.id, t.error);
    if (t.status !== 'failed' && t.status !== 'interrupted') continue;
    const r = shown?.get(t.replyId);
    const ending = r && (JSON.parse(String(r.view_json)) as ReplyView).ending;
    // Several turns share a card; it shows how the last one ended.
    const mine = Number(last.get(t.replyId)?.id ?? t.id) === t.id;
    if (mine && ending && ending.how === 'failed') out.set(t.id, ending.said);
  }
  return out;
}
