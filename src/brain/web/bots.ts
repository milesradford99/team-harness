// Which bots there are and what they are called, and adding, renaming and deleting them (D-88): written to the
// configuration, credentials stored separately, and the running service switches at once (D-109). How they run is
// changed in bot-edit.ts.

import type { FeishuApp } from '../../channels/index.ts';
import {
  type Bot,
  type BotSettings,
  everyBot,
  feishuKey,
  otherBots,
  type RunSettings,
  type Settings,
} from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { readApplied } from '../applied.ts';
import { readLineNow } from '../line.ts';
import { change, type Form, grantsOf, mark, marks, settingsOf, type Web } from './context.ts';
import { historyOf } from './data.ts';
import { serviceOf } from './running.ts';

export type Other = Bot & { id: string; name: string };

export function botsOf(w: Web): Bot[] {
  const s = settingsOf(w);
  return s ? everyBot(s) : [];
}

export function otherOf(w: Web, id: string | undefined): Other | undefined {
  const s = settingsOf(w);
  return s && otherBots(s).find((b) => b.id === id);
}

/**
 * The name given to the first one in the admin console. Its name in Feishu is recorded separately and used in the
 * tutorial for mentioning it.
 */
const NAMED = 'bot-name';

/** If the first one was not renamed, its name in Feishu; deleted ones keep the name on record. */
export function botTitle(w: Web, id: string | undefined): string {
  if (id) return otherOf(w, id)?.name ?? historyOf(w).nameOf(`bot:${id}`);
  const m = marks(w);
  return m.get(NAMED) || m.get('bot') || tr`First bot`;
}

export const GONE = { go: 'bots', bad: tr`This bot does not exist.` };

/** Which one the form is about. */
export const botIn = (w: Web, f: Form) => otherOf(w, f.get('bot'));

/**
 * pending: just added and not used by the service yet; stopped: the line's exit is not right and model requests are
 * disabled, so it is connected to Feishu but cannot do tasks.
 */
export type BotState = 'off' | 'pending' | 'lost' | 'stopped' | 'on';

/** Whether it works now. For the first one this is about the whole service. */
export function stateOf(w: Web, id: string | undefined): BotState {
  const now = serviceOf(w);
  if (now.state !== 'on') return 'off';
  const applied = readApplied(w.state);
  if (id && 'bots' in applied && !applied.bots.includes(id)) return 'pending';
  const online = id ? !now.pulse.offline.includes(id) : now.pulse.online;
  if (!online) return 'lost';
  const { line } = botsOf(w).find((b) => b.id === id)?.settings ?? {};
  return line && readLineNow(w.state.db)?.stopped ? 'stopped' : 'on';
}

type App = Pick<FeishuApp, 'appId' | 'appSecret' | 'domain'>;

/** Whether a name can be used; if not, says why. self: the one being renamed, left out when adding. */
export function badName(w: Web, name: string, self?: Pick<Bot, 'id'>): string | undefined {
  if (!name) return tr`Enter a name for the bot.`;
  if (name.length > 30) return tr`The name of a bot can have at most 30 characters.`;
  const used = botsOf(w).some((b) => !(self && b.id === self.id) && botTitle(w, b.id) === name);
  return used ? tr`The bot name "${name}" is already in use.` : undefined;
}

/** Changes one; returning undefined deletes it. */
type Edit = (b: BotSettings) => BotSettings | undefined;
const edited = (s: Settings | undefined, id: string, to: Edit) =>
  (s?.bots ?? []).flatMap((b) => (b.feishu.appId === id ? (to(b) ?? []) : [b]));

function put(w: Web, id: string, to: Edit, quiet = false) {
  const bots = edited(settingsOf(w), id, to);
  change(w, { bots: bots.length ? bots : undefined }, quiet);
}

/** Whether a bot's model requests use the network line (D-89). For the first one this is at the top level. */
export function lineSwitched(s: Settings, id: string | undefined, on: boolean): Settings {
  const set = <T extends RunSettings>({ useLine: _, ...own }: T) => ({ ...own, ...(on ? {} : { useLine: false }) });
  return (id ? { ...s, bots: edited(s, id, (b) => set(b) as BotSettings) } : set(s)) as Settings;
}

export function switchLine(w: Web, id: string | undefined, on: boolean) {
  const s = settingsOf(w);
  if (!s) return;
  const { bots, useLine } = lineSwitched(s, id, on);
  change(w, id ? { bots } : { useLine });
}

/** A new one first runs like the first: the same agent, model and account; each can be changed later. */
export function addBot(w: Web, name: string, { appId, appSecret, domain }: App) {
  const s = settingsOf(w);
  if (!s?.feishu) throw new Error(tr`Connect Feishu first.`);
  const { agent, model, direct, useLine, bots = [] } = s;
  // The working directory is not copied: two bots should not change files in the same directory by default.
  const { dir: _, ...own } = direct ?? {};
  const run: RunSettings = {
    ...{ ...(agent ? { agent } : {}), ...(useLine === false ? { useLine } : {}) },
    ...(direct ? { direct: own } : model ? { model } : {}),
  };
  change(w, { bots: [...bots, { name, feishu: { appId, ...(domain ? { domain } : {}) }, ...run }] });
  w.state.secrets.set({ name: feishuKey(appId) }, appSecret);
  historyOf(w).remember(`bot:${appId}`, name);
}

/** The credential returned by Feishu: for the same app, only the App Secret is replaced. */
export function renewApp(w: Web, { feishuKey }: Other, { appSecret }: App) {
  if (w.state.secrets.get(feishuKey) === appSecret) return;
  w.state.secrets.set({ name: feishuKey }, appSecret);
  w.applying = true;
}

export function renameBot(w: Web, id: string | undefined, name: string) {
  if (!id) return mark(w, NAMED, name);
  // Names are looked up when needed and do not have to wait for the service to switch.
  put(w, id, (b) => ({ ...b, name }), true);
  historyOf(w).remember(`bot:${id}`, name);
}

/** The conversations, usage and account are kept; if it is added again later, each group has to be enabled again. */
export function dropBot(w: Web, { id, feishuKey }: Other) {
  put(w, id, () => undefined);
  w.state.secrets.remove(feishuKey);
  grantsOf(w).dropBot(id);
}
