// Quota of a Google account (D-104): sends `/usage` in an ACP session. agy answers by itself, without using model quota
// or adding to the transcript (seen in 1.6.4). https://antigravity.google/docs/cli/acp. There is also `agy usage
// --json`, but it ignores the directory of a separate login, so this text is read instead; if it cannot be understood,
// there is no quota to show.
import type { PlanWindow } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Acp } from './acp.ts';
import { type AskOptions, openSession, withAntigravity } from './antigravity-cli.ts';
import { type Spent, spentOn } from './plan.ts';

const WHOSE = tr`Google account`;
/** When the quota is used up, this sentence is all it says: no status code, and not when it comes back. */
const EXHAUSTED = /exhausted your quota/i;
export const isExhausted = (trouble: string) => EXHAUSTED.test(trouble);

const COMMAND = '/usage';
const LIMIT_MS = 10_000;

const GROUPS: Record<string, string> = {
  'Gemini Models': tr`Gemini models`,
  'Claude and GPT models': tr`Claude and GPT models`,
};

/** Grouped by model, with a few windows each; what it gives is how much is left. */
export function windowsIn(text: string): PlanWindow[] {
  const quota = text.split(/^### Quota\s*$/m)[1]?.split(/^### /m)[0] ?? '';
  let models = '';
  const out: PlanWindow[] = [];
  for (const line of quota.split('\n')) {
    const group = /^- \*\*(.+)\*\*\s*$/.exec(line)?.[1];
    if (group) models = GROUPS[group] ?? group;
    const [, span, left, resets, tz] =
      /^\s+- (Weekly|Five Hour) Limit(?: Remaining)?: ([\d.]+)%(?: \(resets (\d{4}-\d\d-\d\d \d\d:\d\d) ([^)]+)\))?/.exec(
        line,
      ) ?? [];
    if (!span) continue;
    const resetsAt = resets ? Date.parse(`${resets.replace(' ', 'T')}${tz === 'UTC' ? 'Z' : ''}`) : undefined;
    out.push({
      span: span === 'Weekly' ? 'week' : '5h',
      ...(models ? { models } : {}),
      used: Math.min(1, Math.max(0, 1 - Number(left) / 100)),
      ...(resetsAt !== undefined && Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  }
  return out;
}

/** Asks in an open session. The answer comes the same way as everything else, so the caller passes on what it hears. */
export class UsageAsker {
  #heard: string[] | undefined;

  /** An update was heard. If it is part of the quota answer, take it and return true. */
  take(u: Record<string, unknown>): boolean {
    if (!this.#heard) return false;
    if (u.sessionUpdate === 'agent_message_chunk') {
      this.#heard.push(String((u.content as { text?: unknown } | undefined)?.text ?? ''));
    }
    return true;
  }

  /** Empty if there is no answer; that must not make the task fail. */
  async ask(acp: Acp, sessionId: string): Promise<PlanWindow[]> {
    const heard: string[] = [];
    this.#heard = heard;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, LIMIT_MS);
    });
    const prompt = [{ type: 'text', text: COMMAND }];
    try {
      await Promise.race([acp.call('session/prompt', { sessionId, prompt }), late]);
      return windowsIn(heard.join(''));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
      this.#heard = undefined;
    }
  }
}

/** Whether this window applies to the model. */
export const covers = ({ models = '' }: PlanWindow, model: string): boolean =>
  /gemini/i.test(models) === /gemini/i.test(model);

/** Which window is used up. If several are, the one that comes back last counts. model is the model in use. */
export function spentIn(windows: PlanWindow[], model: string): Spent {
  const [last] = windows
    .filter((w) => w.used >= 1 && covers(w, model))
    .sort((a, b) => (b.resetsAt ?? Number.POSITIVE_INFINITY) - (a.resetsAt ?? Number.POSITIVE_INFINITY));
  return spentOn(WHOSE, last);
}

/** Starts a process to ask once. Empty with an API key, which has no quota. */
export async function antigravityPlan(o: AskOptions): Promise<PlanWindow[]> {
  const asker = new UsageAsker();
  return withAntigravity(
    o,
    async (acp, cwd) => asker.ask(acp, (await openSession(acp, { cwd, mcpServers: [] })).sessionId),
    { update: (u) => void asker.take(u) },
  );
}
