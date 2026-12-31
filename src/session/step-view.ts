// The steps on the card (D-61): when each step first started, how many are shown, and how each line looks. The state
// only records facts; everything here is a pure function.
import type { CardPanel, Step } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { shortClock } from './clock.ts';

/**
 * A step on the card: what the executor reported plus the start time recorded by the session layer (milliseconds).
 * Those stored by old versions have no at.
 */
export interface ShownStep extends Step {
  at?: number;
  /** Finished on an earlier card and stays there (D-70). */
  past?: true;
}

/** The card moves down: finished steps stay on the old one; the current one and those not started go along. */
export const leaveDone = (steps: readonly ShownStep[]): ShownStep[] =>
  steps.map((s) => (s.state === 'done' ? { ...s, past: true } : s));

/**
 * How many steps are shown at most; earlier ones become one line, "… N earlier steps". This guards against a long
 * request piling up steps,
 * stretching the Feishu card beyond a screen and getting close to the limits of 2,000 characters per panel and 30 KB
 * per card. 8 steps are about one screen on a phone,
 * enough to see the current one and those just finished; at the limit the current step always stays, the rest are the
 * latest, and the lines before and after say how many more there are.
 */
export const MAX_SHOWN_STEPS = 8;

/**
 * Steps reported by the executor: the same step (same text) keeps the start time it has, a newly started one records
 * now; those not started (todo) record nothing.
 */
export function stampSteps(prev: readonly ShownStep[], next: readonly Step[], now: number): ShownStep[] {
  const left = new Map<string, ShownStep[]>();
  for (const s of prev) left.set(s.text, [...(left.get(s.text) ?? []), s]);
  return next.map((s) => {
    const old = left.get(s.text)?.shift();
    const at = old?.at ?? (s.state === 'todo' ? undefined : now);
    const past = old?.past && s.state === 'done';
    return { text: s.text, state: s.state, ...(at === undefined ? {} : { at }), ...(past ? { past } : {}) };
  });
}

const MARK = { done: '✓', doing: '●', todo: '○' } as const;

/** One step as a line: status, start time (left out if an old record has none), and what it does. */
export function stepLine(s: ShownStep): string {
  const at = s.at === undefined ? '' : `${shortClock(s.at)} `;
  return `${MARK[s.state]} ${at}${s.text}`;
}

function took(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return tr`${s}s`;
  return s % 60 ? tr`${Math.floor(s / 60)}m ${s % 60}s` : tr`${s / 60}m`;
}

/** Chooses which steps to show: around the current one (or the last one that started), the latest MAX_SHOWN_STEPS. */
function windowOf(steps: readonly ShownStep[]): { shown: ShownStep[]; before: number; after: number } {
  if (steps.length <= MAX_SHOWN_STEPS) return { shown: [...steps], before: 0, after: 0 };
  let anchor = steps.findLastIndex((s) => s.state === 'doing');
  if (anchor < 0) anchor = steps.findLastIndex((s) => s.state !== 'todo');
  if (anchor < 0) anchor = steps.length - 1;
  const start = Math.max(0, anchor - MAX_SHOWN_STEPS + 1);
  const end = Math.min(steps.length, Math.max(anchor + 1, start + MAX_SHOWN_STEPS));
  return { shown: steps.slice(start, end), before: start, after: steps.length - end };
}

/**
 * The "Progress" panel on the card: the title has the number of steps, and beyond the limit the rest become a line
 * before and after. whole: steps on earlier cards count as well.
 */
export function stepPanel(
  v: {
    phase: 'queued' | 'working' | 'held' | 'refused' | 'ended';
    earlier: readonly ShownStep[];
    steps: readonly ShownStep[];
    workedMs: number;
  },
  whole = false,
): CardPanel[] {
  const every = [...v.earlier, ...v.steps];
  const all = whole ? every : every.filter((s) => !s.past);
  if (!all.length) return [];
  const { shown, before, after } = windowOf(all);
  const lines = [
    ...(before ? [tr`… ${before} earlier ${plural(before, 'step')}`] : []),
    ...shown.map(stepLine),
    ...(after ? [tr`… ${after} later ${plural(after, 'step')}`] : []),
  ];
  const count =
    all.length < every.length
      ? tr`${all.length} ${plural(all.length, 'step')} since the addition, total time`
      : tr`${all.length} ${plural(all.length, 'step')}, time`;
  const title = v.phase === 'working' ? tr`Progress` : tr`Progress (${count} ${took(v.workedMs)})`;
  return [{ title, lines }];
}
