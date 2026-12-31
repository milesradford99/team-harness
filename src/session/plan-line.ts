// A line at the bottom of the card: how much of the account's plan quota is used (D-104).
import type { PlanWindow } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { shortClock } from './clock.ts';

export const SPAN_NAMES: Record<PlanWindow['span'], string> = { '5h': tr`5-hour`, week: tr`weekly` };

/** The share used, as a whole number. */
export const percent = (used: number): number => Math.round(used * 100);

/**
 * Such as "Plan quota: 5-hour 83% used, resets at 14:46; weekly 40% used, resets at 12-30 09:00"; the shorter one
 * first. Empty if there is none.
 */
export function planLine(windows: PlanWindow[]): string {
  const [first] = windows;
  if (!first) return '';
  // If all of them only cover the same group of models, that is said once at the beginning.
  const same = windows.every((w) => w.models === first.models);
  const parts = [...windows]
    .sort((a, b) => Number(a.span === 'week') - Number(b.span === 'week'))
    .map(({ span, models, used, resetsAt }) => {
      const name = same || !models ? SPAN_NAMES[span] : `${models} ${SPAN_NAMES[span]}`;
      return tr`${name} ${percent(used)}% used${resetsAt ? tr`, resets at ${shortClock(resetsAt)}` : ''}`;
    });
  return tr`${same && first.models ? tr`${first.models} quota` : tr`Plan quota`}: ${parts.join(tr`. `)}`;
}
