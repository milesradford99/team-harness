// Which bots are in use now (D-88). Everything goes bot by bot: the first and the others, sandboxed and direct, are
// checked, switched to other models and run the same way.

import type { KeyAccount } from './accounts.ts';
import type { ModelSettings } from './run-settings.ts';
import { feishuKey } from './secrets.ts';
import type { Settings } from './settings.ts';

/**
 * Which model of which provider: the model name belongs to the bot, the address and where the key goes belong to the
 * account (D-90).
 */
export type Service = ModelSettings & Pick<KeyAccount, 'url' | 'auth'>;

/**
 * The settings as if it were the only bot: the account is already looked up, and line is only there if it really uses
 * the line (D-89).
 */
export interface OwnSettings extends Omit<Settings, 'model' | 'bots'> {
  model?: Service;
}

export interface Bot {
  /** The id of its Feishu app; missing for the first. */
  id: string | undefined;
  /** What the admin console calls it; missing for the first, which goes by its name in Feishu. */
  name: string | undefined;
  settings: OwnSettings;
  /** The name of its App Secret in secrets.json. */
  feishuKey: string;
}

/**
 * Account and line are settled here once, and everything after only looks at the result: address and key always come
 * from the same account (INV-19);
 * where the switch is off, there is no line, so it is never used in one place and not in another.
 */
function alone({ line, model, bots: _, ...own }: Settings): OwnSettings {
  const a = model && own.accounts?.[model.account];
  return {
    ...own,
    ...(model && a?.type === 'key' ? { model: { ...model, url: a.url, auth: a.auth } } : {}),
    ...(line && own.useLine !== false ? { line } : {}),
  };
}

/** Those other than the first. Only with Feishu. */
export function otherBots(s: Settings): (Bot & { id: string; name: string })[] {
  if (s.channel !== 'feishu') return [];
  const { agent: _agent, model: _model, direct: _direct, useLine: _useLine, bots = [], ...shared } = s;
  return bots.map(({ name, ...own }) => ({
    ...{ id: own.feishu.appId, name },
    settings: alone({ ...shared, ...own }),
    feishuKey: feishuKey(own.feishu.appId),
  }));
}

export function firstBot(s: Settings): Bot {
  return { id: undefined, name: undefined, settings: alone(s), feishuKey: feishuKey() };
}

/** All of them, the first one first. */
export const everyBot = (s: Settings): Bot[] => [firstBot(s), ...otherBots(s)];

/** The settings of the bot with this id when it is direct; undefined if it is sandboxed or was deleted. */
export const directOf = (s: Settings | undefined, id: string | undefined) =>
  s && everyBot(s).find((b) => b.id === id)?.settings.direct;

export const anySandboxed = (s: Settings): boolean => everyBot(s).some((b) => !b.settings.direct);
export const anyDirect = (s: Settings): boolean => everyBot(s).some((b) => b.settings.direct);
