// Sessions: a thread, or the main chat of a private chat or ordinary group, with many turns one after the other. Splits
// the agent's own conversation record by turn for the session page.
import { type AgentName, type RecordEntry, readRecord, readRunning, type SessionRecord } from '../../executor/index.ts';
import type { PastTurn } from '../../session/index.ts';
import { homesOf, sessionRunOf } from '../direct.ts';
import { settingsOf, type Web } from './context.ts';

export interface Session {
  key: string;
  /** Oldest first. */
  turns: PastTurn[];
}

/** Latest activity first. turns has the newest first. */
export const sessionsOf = (turns: PastTurn[]): Session[] =>
  [...Map.groupBy(turns, (t) => t.sessionKey)].map(([key, list]) => ({ key, turns: list.reverse() }));

/** A turn and its part of the record. Without a turn, it was done by someone who took over in the terminal. */
export interface Section {
  turn?: PastTurn;
  entries: RecordEntry[];
}

const began = (t: PastTurn) => Date.parse(t.startedAt ?? t.createdAt);

/**
 * In which turn a message in the record was received: a session only runs one turn at a time, so the time tells.
 * Some agents only record seconds, which makes it look a little earlier than the start of the turn, so the start is
 * compared in seconds as well; if it falls into the same second as the end of the previous turn, it counts for the
 * later one.
 */
function turnAt(turns: PastTurn[], at: number): PastTurn | undefined {
  const start = (t: PastTurn) => (at % 1000 ? began(t) : Math.floor(began(t) / 1000) * 1000);
  return turns.findLast((t) => t.startedAt && start(t) <= at && (!t.endedAt || at <= Date.parse(t.endedAt)));
}

/** Splits at the messages received. turns has the oldest first. */
export function sectionsOf(turns: PastTurn[], entries: RecordEntry[]): Section[] {
  // Messages merged into another task are already in the record of that turn.
  const mine = turns.filter((t) => t.status !== 'joined');
  const all = mine.map((turn) => ({ at: began(turn), section: { turn, entries: [] } as Section }));
  let now: Section | undefined;
  // Some agents record the system prompt first and then the message received.
  let before: RecordEntry[] = [];
  for (const e of entries) {
    if (e.kind !== 'received') {
      (now?.entries ?? before).push(e);
      continue;
    }
    const at = Date.parse(e.at);
    const turn = turnAt(mine, at);
    if (!now || now.turn !== turn) {
      now = all.find((x) => turn && x.section.turn === turn)?.section;
      if (!now) {
        now = { entries: [] };
        all.push({ at, section: now });
      }
    }
    now.entries.push(e, ...before);
    before = [];
  }
  return all.sort((a, b) => a.at - b.at).map((x) => x.section);
}

const runOf = (w: Web, key: string, last: PastTurn | undefined) => ({
  dataDir: w.state.dataDir,
  agent: (last?.agent ?? 'claude-code') as AgentName,
  direct: sessionRunOf(w.state, settingsOf(w), last?.bot, key),
});

/** The main chat starts a new session every day (D-69); the earlier ones that were kept are read too. */
export function recordOf(w: Web, { key, turns }: Session): SessionRecord {
  const last = turns.at(-1);
  return readRecord(runOf(w, key, last), {
    key,
    sessionId: last?.agentSessionId,
    earlier: { ids: last?.past.map((p) => p.id) ?? [], homes: homesOf(w.state.dataDir, settingsOf(w), last?.bot) },
    threadKey: last?.front ? last.threadKey : undefined,
  });
}

/** What the running turn has done so far. */
export const runningOf = (w: Web, { key, turns }: Session): RecordEntry[] =>
  readRunning(runOf(w, key, turns.at(-1)), { key, sessionId: turns.at(-1)?.agentSessionId });
