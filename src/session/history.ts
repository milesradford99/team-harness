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

export type PastTurnQuery = { id?: number; sessionKey?: string; before?: number; limit?: number };

/** Newest first. */
export function pastTurns(db: DatabaseSync, q: PastTurnQuery = {}): PastTurn[] {
  const rows = db
    .prepare(
      `SELECT t.*, p.session_key, p.claude_session_id, p.agent, p.past_json FROM turns t JOIN topics p ON p.thread_key = t.thread_key
       WHERE (?1 IS NULL OR t.id = ?1) AND (?2 IS NULL OR t.id < ?2) AND (?3 IS NULL OR p.session_key = ?3)
       ORDER BY t.id DESC LIMIT ?4`,
    )
    .all(q.id ?? null, q.before ?? null, q.sessionKey ?? null, q.limit ?? 50) as Record<
    string,
    string | number | null
  >[];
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
