// The settings of a bot: its Feishu app and how its agent runs (run-settings.ts). Those of the first bot are at the top
// level, the rest are in bots (D-88).

import { tr } from '../lang/index.ts';
import { type RunSettings, runSettings } from './run-settings.ts';
import { httpUrl, type Shape, section } from './shape.ts';

export interface FeishuSettings {
  appId: string;
  /** The address of the open platform, https://open.feishu.cn by default; for Lark write https://open.larksuite.com. */
  domain?: string;
  /** false stops showing answers as they are written, which saves Feishu API quota (D-61). */
  stream?: boolean;
}

/** Bots other than the first. Their App Secrets are in secrets.json; see feishuKey for the names. */
export interface BotSettings extends RunSettings {
  /** What the admin console calls it; must be unique. */
  name: string;
  feishu: FeishuSettings;
}

const MAX_NAME = 30;

export function feishuSettings(value: unknown): FeishuSettings {
  const { appId, domain, stream } = section(value, 'feishu', ['appId', 'domain', 'stream']);
  if (typeof appId !== 'string' || !/^cli_[0-9a-f]{16}$/i.test(appId)) {
    throw new Error(tr`The format of feishu.appId is wrong; it must be cli_ followed by 16 characters.`);
  }
  if (stream !== undefined && typeof stream !== 'boolean') throw new Error(tr`feishu.stream must be true or false.`);
  return {
    appId,
    ...(domain === undefined ? {} : { domain: httpUrl(domain, 'feishu.domain') }),
    ...(stream === undefined ? {} : { stream }),
  };
}

function botSettings(value: unknown): BotSettings {
  const b: Shape = section(value, tr`Each entry in bots`, ['name', 'feishu', 'agent', 'model', 'direct', 'useLine']);
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > MAX_NAME) {
    throw new Error(tr`name (the bot name) in bots must have 1 to ${MAX_NAME} characters.`);
  }
  return { name: b.name.trim(), feishu: feishuSettings(b.feishu), ...runSettings(b) };
}

/** first: the Feishu app of the first bot; without Feishu there can be no other bots. */
export function botsSettings(value: unknown, first: FeishuSettings | undefined): BotSettings[] {
  if (!Array.isArray(value)) throw new Error(tr`bots must be a list.`);
  if (!first) throw new Error(tr`bots can only be set after connecting Feishu.`);
  const bots = value.map(botSettings);
  const ids = [first, ...bots.map((b) => b.feishu)].map((f) => f.appId.toLowerCase());
  const again = ids.find((id, i) => ids.indexOf(id) !== i);
  if (again) throw new Error(tr`The Feishu app ${again} is used twice; every bot needs its own app.`);
  const names = bots.map((b) => b.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new Error(tr`The bot name "${twice}" is used twice.`);
  return bots;
}
