// What becomes of the backup accounts when the model or the first account changes (D-105): each one that stays is asked
// once more with the new model and thinking effort, and if one fails nothing is saved.

import type { Bot, RunSettings, Settings } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { tryModel } from '../models.ts';
import { reasonOf } from '../repairs.ts';
import { accountOf } from './accounts.ts';
import type { Web } from './context.ts';

type Direct = NonNullable<Settings['direct']>;

/**
 * The backup accounts that stay after the first account changed: only if the agent is the same and still uses
 * registered accounts; the one that became the first is removed.
 */
export function keptSpares(old: Pick<RunSettings, 'agent' | 'direct'>, agent: string, account: string | undefined) {
  if (!account || agent !== (old.agent ?? 'claude-code')) return {};
  const spares = (old.direct?.spares ?? []).filter((x) => x !== account);
  return spares.length ? { spares, ...(old.direct?.autoSwitch ? { autoSwitch: true } : {}) } : {};
}

/**
 * The settings that are not in the same form, kept as they are when something else changes: the environment variables
 * passed along, and the account's own tools that are turned off (D-119).
 */
export const lasting = ({ env, accountTools }: Partial<Direct> = {}): Direct => ({
  ...(env ? { env } : {}),
  ...(accountTools === undefined ? {} : { accountTools }),
});

/** What the bot is like when it uses this backup account. */
export function withAccount(bot: Pick<Bot, 'id' | 'settings'>, account: string): Bot {
  const { spares: _, autoSwitch: _auto, ...direct } = bot.settings.direct as Direct;
  return { ...bot, settings: { ...bot.settings, direct: { ...direct, account } } } as Bot;
}

/** Really asks each backup account once and returns why it failed. */
export async function trySpares(w: Web, bot: Pick<Bot, 'id' | 'settings'>): Promise<string | undefined> {
  for (const id of bot.settings.direct?.spares ?? []) {
    const r = await tryModel(w.state, withAccount(bot, id));
    if (!('bad' in r)) continue;
    const why = reasonOf(r.bad);
    return tr`The backup account "${accountOf(w, id)?.name ?? id}" could not be verified: ${why}`;
  }
  return undefined;
}
