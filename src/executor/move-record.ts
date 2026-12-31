// When the account changes, moves a session's transcript to the other account's directory (D-105). Each account keeps
// its transcripts in its own directory (D-78), and without this the conversation could not continue. It is copied and
// the original stays, since the conversation may mention file paths there. The seal is kept in the session directory
// and goes with the session; it is checked before and after the move (INV-05).
import { copyFileSync, cpSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentName } from './agent.ts';
import { AGENTS } from './executor.ts';
import { sessionPaths } from './session-dir.ts';
import { checkTranscript, locate, transcriptsIn } from './transcript.ts';

export interface Move {
  dataDir: string;
  agent: AgentName;
  /** Directories of the two accounts (login.ts). */
  from: string;
  to: string;
}

/**
 * Moves it and returns whether it can still be continued, with the same meaning as Executor.transcript; anything but ok
 * is not moved.
 */
export function moveRecord(
  { dataDir, agent, from, to }: Move,
  sessionKey: string,
  sessionId: string,
): 'ok' | 'missing' | 'changed' {
  const p = sessionPaths(dataDir, sessionKey);
  const [old, next] = [transcriptsIn(from, AGENTS[agent]), transcriptsIn(to, AGENTS[agent])];
  const file = locate(old, sessionId);
  const state = checkTranscript(old, p, sessionId);
  if (!file || state !== 'ok') return state;
  const target = join(next.root, file);
  mkdirSync(dirname(target), { recursive: true });
  const folder = old.folder?.(file);
  if (folder && existsSync(join(old.root, folder)))
    cpSync(join(old.root, folder), join(next.root, folder), { recursive: true });
  // An older, shorter transcript may be left from working with that account before: replace it entirely. Write first
  // and then swap, so that the old one survives an interruption.
  copyFileSync(join(old.root, file), `${target}.moving`);
  renameSync(`${target}.moving`, target);
  return checkTranscript(next, p, sessionId);
}

/** Whether this session's transcript is in the account's directory. */
export const hasRecord = (agent: AgentName, home: string, sessionId: string): boolean =>
  locate(transcriptsIn(home, AGENTS[agent]), sessionId) !== undefined;
