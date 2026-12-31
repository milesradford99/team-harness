// Which bots cannot reach their model: login expired, API key no longer valid. Shared by the overview and "Find out
// why".
// Taken from the result of the last task without asking the model for it; once the login, account or key has changed,
// earlier failures no longer count.
import { AUTH_SAID } from '../../../executor/index.ts';
import { type PastTurn, whyNot } from '../../../session/index.ts';
import { accountIn, accountOf, renewedAt } from '../accounts.ts';
import { botsOf } from '../bots.ts';
import { marks, type Web } from '../context.ts';

export interface LockedOut {
  /** The first bot has no number. */
  bot: string | undefined;
  said: string;
  /** Which account it uses; missing if it uses this machine's login. */
  account: string | undefined;
  type: 'key' | 'login' | undefined;
  /** Which model to ask when verifying a new key. */
  model: string | undefined;
}

const SAID: string[] = Object.values(AUTH_SAID);

export function lockedOut(w: Web, turns: PastTurn[]): LockedOut[] {
  const m = marks(w);
  return botsOf(w).flatMap((b) => {
    const account = accountIn(b.settings);
    // If there was no new task since the settings changed, only the next one can tell.
    const changed = Number(m.get(b.id ? `bot:${b.id}` : 'model-ok') ?? 0);
    const since = Math.max(changed, renewedAt(w, account));
    const last = turns.find((t) => t.bot === b.id && (t.status === 'done' || t.status === 'failed'));
    if (last?.status !== 'failed' || Date.parse(last.createdAt) < since) return [];
    const said = whyNot(w.state.db, [last]).get(last.id);
    if (!said || !SAID.includes(said)) return [];
    const a = accountOf(w, account);
    const type = a && (a.type === 'key' ? ('key' as const) : ('login' as const));
    return [{ bot: b.id, said, account: a && account, type, model: b.settings.model?.name }];
  });
}
