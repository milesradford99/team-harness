// What the session layer records: a thread, a turn, and the context that came with a command. How it is stored is in
// store.ts.
import type { Attachment, HistoryMessage, Identity, SessionRepo, ThreadRef } from '../contracts/index.ts';
import type { Chosen } from './cold-talk.ts';
import type { Given } from './supplement.ts';

/**
 * held: waits for a person before it can start: an admin to enable the group, or the requester to choose the conversation
 * (D-130); goes back to pending afterwards. stopped: someone clicked Stop.
 * joined: something the requester added while a task was running; that turn has read it, so it has no turn of its own
 * (D-70).
 */
export type TurnStatus =
  'pending' | 'running' | 'held' | 'done' | 'failed' | 'interrupted' | 'stopped' | 'rejected' | 'joined';

/** What came with the command (D-69). All for reference only; the command is just prompt. */
export interface Brief {
  /** The message quoted in the main chat. */
  quoted?: HistoryMessage;
  /** When a task is started: recent messages of the main chat and the front's note. */
  chat?: HistoryMessage[];
  /** There is more chat before this that was not included: from which moment (milliseconds) to page back. */
  earlier?: number;
  note?: string;
  /** The problems of the service this task was started to analyze (D-136). */
  problems?: string;
}

export interface Turn {
  id: number;
  threadKey: string;
  sessionKey: string;
  thread: ThreadRef;
  commander: Identity;
  /**
   * The id of the message that started this turn; if it was not something a person said, see turn-kinds.ts for the
   * prefixes.
   */
  messageId: string;
  prompt: string;
  /** The attachments of that message. */
  attachments: Attachment[];
  brief: Brief;
  status: TurnStatus;
  /** Which request it belongs to, that is, which card it updates: the number of that request's first turn (D-61). */
  replyId: number;
  createdAt: number;
  /** The service was stopped normally while it was running, not killed. */
  paused: boolean;
}

/** An earlier conversation: the agent's session id, and which agent it belongs to. */
export interface PastTalk {
  id: string;
  agent: string;
}

export interface Topic {
  threadKey: string;
  sessionKey: string;
  /** The agent's session id and which agent it belongs to: it cannot be resumed with another agent (D-63). */
  agentSessionId: string | undefined;
  agent: string;
  /** How far the thread's history was read (an opaque cursor from the channel, D-51). */
  historyCursor: string | undefined;
  /** The group's instructions this session has; undefined until a turn has given them (D-128). */
  supplement: Given | undefined;
  /** Whether to continue a long conversation or start a new one, and which state of it that was about (D-130). */
  chosen: Chosen | undefined;
  /** Conversations of this thread that were replaced by a new one, oldest first (D-130). */
  past: PastTalk[];
  /** The repositories placed into the working directory when the thread started; undefined if none were placed yet. */
  repos: SessionRepo[] | undefined;
  /**
   * The working directory was cleaned up after long inactivity, or the service was restored from a backup; the next
   * turn has to prepare it again and say so (D-75).
   */
  recycled: boolean;
  /**
   * For the front: what this session was based on, a change of which means a new session; and when it started (D-69).
   */
  basis: string | undefined;
  since: number;
}

export interface Extras {
  /** Which request this continues, updating its card; without it, it is a new one. */
  replyId?: number | undefined;
  attachments?: Attachment[] | undefined;
  brief?: Brief | undefined;
}

/** A row of the table of topics. */
export function topicOf(r: Record<string, string | null>): Topic {
  const parsed = <T>(json: string | null | undefined) => (json ? (JSON.parse(json) as T) : undefined);
  return {
    threadKey: String(r.thread_key),
    sessionKey: String(r.session_key),
    agentSessionId: r.claude_session_id ?? undefined,
    agent: r.agent ?? 'claude-code',
    supplement: parsed(r.supplement_json),
    chosen: parsed(r.chosen_json),
    past: parsed(r.past_json) ?? [],
    repos: parsed(r.repos_json),
    ...{ recycled: !!r.recycled_at, basis: r.basis ?? undefined, historyCursor: r.history_cursor ?? undefined },
    since: Date.parse(String(r.renewed_at ?? r.created_at)),
  };
}
