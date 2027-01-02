// A task the service starts by itself, in the private chat of an admin who agreed to it beforehand: analyzing the
// problems of the service (D-136). From then on it is a task like any other, with that admin as the requester.
import type { Identity, TurnTool } from '../contracts/index.ts';
import { problemBrief, REPORT_TOOL } from './problem-guide.ts';
import type { SessionStore, Turn } from './store.ts';

export interface Analysis {
  who: Identity;
  title: string;
  /** What to do, as the admin confirmed it. */
  prompt: string;
  /** The first message in the task's thread. */
  opening: string;
  /** What was collected, for the agent only. */
  problems: string;
}

/** Keeps a bug report and returns what to tell the agent (implemented by brain). */
export type KeepReport = (title: string, body: string) => string;

const problemsOf = (store: SessionStore, turn: Turn) => store.first(turn.threadKey)?.brief.problems;

/** What was collected, for a conversation that does not have it yet. */
export function analysisBrief(store: SessionStore, turn: Turn): string | undefined {
  const problems = problemsOf(store, turn);
  return problems && problemBrief(problems);
}

/** Only the task that analyzes problems can report bugs. */
export const reportTools = (store: SessionStore, keep: KeepReport | undefined, turn: Turn): TurnTool[] =>
  keep && problemsOf(store, turn)
    ? [{ ...REPORT_TOOL, call: async ({ title, body }) => keep(String(title), String(body)) }]
    : [];
