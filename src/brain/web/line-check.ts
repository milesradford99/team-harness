// Which bots use the network line (D-89), each of which really asks something once before it is enabled. The page and
// buttons are in line-step.ts, the switch of each bot is in line-switch.ts.
import {
  type Bot,
  everyBot,
  firstBot,
  type LineSettings,
  type OwnSettings,
  type Settings,
} from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { isDirect } from '../direct.ts';
import { askThroughLine, ModelError, openSplit } from '../direct-line.ts';
import { checkMode } from '../model-check.ts';
import { botTitle } from './bots.ts';
import type { Web } from './context.ts';
import { switching } from './mode-step.ts';

/** Only for finding out who would use the line; the contents do not matter. */
const ANY: LineSettings = { proxy: '', exit: { ip: '-', region: '-' } };
/**
 * Which bots use the line once it is set up (D-89). While switching modes only the first one is concerned, the others
 * stay as they are.
 */
export function usersOf(w: Web, s: Settings, line = ANY): Bot[] {
  const next = { ...s, line };
  return (switching(w) ? [firstBot(next)] : everyBot(next)).filter((b) => b.settings.line);
}
/**
 * Which bot tests and defaults go by: the first one that uses the line, or the first one if it is turned off
 * for all.
 */
export function sampleOf(w: Web, s: Settings): OwnSettings {
  const { line: _, ...own } = (usersOf(w, s)[0] ?? firstBot(s)).settings;
  return own;
}
/** As soon as one bot in direct mode uses the line, the domains that go through it have to be changeable. */
export const listed = (w: Web, s: Settings): OwnSettings | undefined =>
  usersOf(w, s).find((b) => b.settings.direct)?.settings ?? (s.direct && firstBot(s).settings);

/** The provider does not serve the region of the exit: that is the wrong line, not a problem of the key or login. */
const BLOCKED = /request not allowed|region|country/i;

/**
 * Really asks the model once through this line and says why if it does not work.
 * reached: the request got to the provider and only the key is invalid, the login expired, the quota is used up or the
 * like. The line is fine then, and enabling it has to be possible first:
 * signing in again and changing the key both go out through the line, and with each waiting for the other neither could
 * be repaired.
 */
async function problemOf(w: Web, { settings: next }: Bot, line: LineSettings) {
  const found = (text: string, reached: boolean) => ({ text, reached: reached && !BLOCKED.test(text) });
  if (!isDirect(next)) {
    const text = (await checkMode(w.state, { settings: next })).find((c) => c.level === 'fail')?.text;
    return text === undefined ? undefined : found(text, /(?:模型服务返回|The model service returned) \d{3}/.test(text));
  }
  try {
    const open = await openSplit(w.state, next, line);
    await askThroughLine(w.state, next, open).finally(open.close);
    return undefined;
  } catch (e) {
    return found((e as Error).message, e instanceof ModelError);
  }
}

export interface Trouble {
  bot: Bot;
  text: string;
  /** The request got to the provider, so the line is fine. */
  reached: boolean;
}

/**
 * Tries the bots that use the line one by one. If a request did not get to the provider, the rest is not tried; the
 * same agent and account is only tried once.
 */
export async function troubleOf(w: Web, s: Settings, line: LineSettings): Promise<Trouble | undefined> {
  const tried = new Set<string>();
  let last: Trouble | undefined;
  const many = everyBot(s).length > 1;
  for (const bot of usersOf(w, s, line)) {
    const { agent, direct, model } = bot.settings;
    const same = JSON.stringify([agent, direct, model?.account]);
    if (tried.has(same)) continue;
    tried.add(same);
    const p = await problemOf(w, bot, line);
    if (!p) continue;
    const found = { ...p, bot, text: many ? tr`Bot "${botTitle(w, bot.id)}": ${p.text}` : p.text };
    if (!p.reached) return found;
    // A problem with the login or key of the first bot leads back to the step for the model, so it is mentioned first.
    last ??= found;
  }
  return last;
}
