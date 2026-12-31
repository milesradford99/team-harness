// Quota of a Claude subscription (D-104). Claude Code reports it by itself during tasks, so there is no need to ask; a
// manual refresh asks once, without using model quota. The usage of each window (unifiedWindows) and the call used for
// refreshing are missing from the official types or marked as subject to change, so anything not understood counts as
// missing and does not affect the task.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { PlanWindow, TurnEvent } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Asking } from './agent-models.ts';
import { withClaude } from './claude-ask.ts';
import { type Spent, spentOn } from './plan.ts';
import { CLAUDE_ASKS_PLAN } from './turn-env.ts';

const WHOSE = tr`Claude account`;

/** Its names for the windows. */
const WINDOWS: Record<string, Pick<PlanWindow, 'span' | 'models'>> = {
  five_hour: { span: '5h' },
  seven_day: { span: 'week' },
  seven_day_opus: { span: 'week', models: 'Opus' },
  seven_day_sonnet: { span: 'week', models: 'Sonnet' },
};
const windowOf = (name: string | undefined) => (name && Object.hasOwn(WINDOWS, name) ? WINDOWS[name] : undefined);

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Loose) : {});

/** Usage is written as 0 to 1; times are seconds in some places and ISO in others. */
function windowsIn(all: Loose, whole: number): PlanWindow[] {
  return Object.entries(all).flatMap(([name, value]) => {
    const known = windowOf(name);
    const { utilization, resetsAt, resets_at = resetsAt } = obj(value);
    if (!known || typeof utilization !== 'number') return [];
    const at = typeof resets_at === 'number' ? resets_at * 1000 : Date.parse(String(resets_at));
    const used = Math.min(1, Math.max(0, utilization / whole));
    return [{ ...known, used, ...(Number.isFinite(at) ? { resetsAt: at } : {}) }];
  });
}

/** Follows the quota it reports during a conversation. */
export class ClaudePlan {
  #refused: Spent | undefined;

  read(m: SDKMessage): Extract<TurnEvent, { type: 'plan' }>[] {
    if (m.type !== 'rate_limit_event') return [];
    const { status, rateLimitType, resetsAt, ...rest } = m.rate_limit_info;
    const at = resetsAt === undefined ? {} : { resetsAt: resetsAt * 1000 };
    const which = windowOf(rateLimitType);
    // If the window is not known, only say that the quota is used up; the time it gives for coming back still counts
    // (D-105).
    this.#refused = status === 'rejected' ? spentOn(WHOSE, { ...which, ...at }) : undefined;
    const windows = windowsIn(obj((rest as Loose).unifiedWindows), 1);
    return windows.length ? [{ type: 'plan', windows }] : [];
  }

  /** This request was stopped by the plan's quota, not by the rate limit of an API key. */
  spent(status: number | null | undefined): Spent | undefined {
    return status === 429 ? this.#refused : undefined;
  }
}

/** Asks how much of each window is used; empty with an API key or without a login. */
export const claudePlan = (o: Asking): Promise<PlanWindow[]> =>
  withClaude({ ...o, quiet: CLAUDE_ASKS_PLAN }, async (session) => {
    const now = await session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    const limits = obj(now.rate_limits);
    const scoped = (Array.isArray(limits.model_scoped) ? limits.model_scoped : []).flatMap((m) => {
      const { display_name: models } = obj(m);
      return windowsIn({ seven_day: m }, 100).map((w) => ({ ...w, ...(typeof models === 'string' ? { models } : {}) }));
    });
    const windows = windowsIn(limits, 100);
    // If the same model is in both places, keep one.
    return [...windows, ...scoped.filter((s) => !windows.some((w) => w.models === s.models))];
  });
