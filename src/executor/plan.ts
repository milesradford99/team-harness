// What the quotas of all subscription plans have in common (D-104): what to say when one is used up, and what a failure
// carries. How each is asked and recognized is in claude-plan.ts and antigravity-plan.ts.
import type { PlanLimit, PlanWindow } from '../contracts/index.ts';
import { language, tr } from '../lang/index.ts';

/**
 * The quota is used up: a sentence for people in the thread, when it comes back (if known), and which models it applies
 * to.
 */
export interface Spent extends PlanLimit {
  said: string;
}

/** Goes into the final event of a turn. */
export const endedBy = (s: Spent | undefined) => {
  if (!s) return {};
  const { said, ...spent } = s;
  return { said, spent };
};

const SPANS: Record<PlanWindow['span'], string> = { '5h': tr`5-hour`, week: tr`weekly` };

/**
 * Says which window of which account it is; if the window is not known, only the account. whose is like "Claude
 * account".
 */
export function spentOn(whose: string, w: Partial<PlanWindow> = {}): Spent {
  const which = w.span ? [w.models, SPANS[w.span]].filter(Boolean).join(' ') : '';
  // Chinese has a space next to Latin letters and digits.
  const gap = language === 'zh' && /^[A-Za-z0-9]/.test(which) ? ' ' : '';
  return {
    said: which
      ? tr`The ${`${gap}${which}`} quota of the ${whose} is used up`
      : tr`The quota of the ${whose} is used up`,
    ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
    ...(w.models ? { models: w.models } : {}),
  };
}

/** A question outside a task (a check) hit a used-up quota. */
export class PlanSpent extends Error {
  readonly spent: Spent;
  constructor(spent: Spent) {
    super(spent.said);
    this.spent = spent;
  }
}
