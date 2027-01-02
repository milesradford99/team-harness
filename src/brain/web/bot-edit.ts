// Changes how a bot runs, the same for the first and the others (D-116): really asks once as if it were the only one,
// and writes the configuration only if that passes; otherwise what is in use stays.

import {
  type Accounts,
  AGENT_EFFORTS,
  AGENT_NAMES,
  type Bot,
  type BotSettings,
  EFFORT_NAMES,
  everyBot,
  parseSettings,
  type RunSettings,
  type Settings,
} from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { tryModel } from '../models.ts';
import { reasonOf } from '../repairs.ts';
import { botsOf } from './bots.ts';
import { change, type Form, mark, settingsOf, type Web } from './context.ts';
import { FIRST } from './data.ts';
import { modeOf, park } from './mode-step.ts';
import { trySpares } from './spares.ts';
import { explain } from './vendors.ts';

/** Which page has this bot's settings. */
export const hrefOf = (id: string | undefined) => `bots/${id ?? FIRST}`;

export const anyOf = (w: Web, id: string | undefined): Bot | undefined => botsOf(w).find((b) => b.id === id);
/** Which one the form is about: empty is the first, a missing field means it does not say. */
export const anyIn = (w: Web, f: Form): Bot | undefined =>
  f.all('bot').length ? anyOf(w, f.get('bot') || undefined) : undefined;

/** The settings about how it runs, as written in the configuration. */
export function runOf(w: Web, id: string | undefined): RunSettings {
  const s = settingsOf(w);
  const { agent, model, direct } = (id ? s?.bots?.find((b) => b.feishu.appId === id) : s) ?? {};
  return { ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(direct ? { direct } : {}) };
}

/** Another way to run; whether it uses the line stays as it was unless given (D-89). */
const running = <T extends RunSettings>(
  { agent: _agent, model: _model, direct: _direct, ...kept }: T,
  run: RunSettings,
) => {
  if ('useLine' in run && run.useLine !== false) {
    const { useLine: _, ...rest } = kept;
    const { useLine: _r, ...next } = run;
    return { ...rest, ...next } as T;
  }
  return { ...kept, ...run } as T;
};

const edited = (s: Settings, id: string | undefined, run: RunSettings): Settings =>
  id
    ? { ...s, bots: (s.bots ?? []).map((b): BotSettings => (b.feishu.appId === id ? running(b, run) : b)) }
    : running(s, run);

/**
 * The configuration as if this were the only bot, with the new way to run, not saved yet; throws if it is not valid.
 */
export function trialOf(w: Web, id: string | undefined, run: RunSettings, add: Accounts = {}): Bot {
  const s = settingsOf(w) as Settings;
  const next = parseSettings({ ...edited(s, id, run), accounts: { ...s.accounts, ...add } });
  return everyBot(next).find((b) => b.id === id) as Bot;
}

/**
 * Switches to another way to run. add: new accounts to register with it. The account used before is kept and can be
 * deleted on the accounts page (D-90).
 */
export function setRun(w: Web, id: string | undefined, run: RunSettings, add: Accounts = {}) {
  const to = run.direct ? 'direct' : 'sandbox';
  // When the first one switches modes, the side it leaves is recorded so switching back needs no typing (D-78).
  if (!id && modeOf(w) !== to) park(w);
  const s = settingsOf(w) as Settings;
  const accounts = { ...s.accounts, ...add };
  const { agent, model, direct, useLine, bots } = edited(s, id, run);
  const own = id ? { bots } : { agent, model, direct, useLine };
  change(w, { ...own, ...(Object.keys(accounts).length ? { accounts } : {}) });
}

/**
 * Really asks once, for each backup account too, and saves only if all pass. key: an API key not saved yet. Returns the
 * reason if it failed.
 */
export async function tryRun(
  w: Web,
  id: string | undefined,
  run: RunSettings,
  { add, key }: { add?: Accounts; key?: string | undefined } = {},
): Promise<{ bad: string } | { images: boolean | undefined }> {
  const { agent = 'claude-code', model, direct } = run;
  const effort = (model ?? direct)?.effort;
  if (effort && !AGENT_EFFORTS[agent].includes(effort))
    return { bad: tr`${AGENT_NAMES[agent]} does not support the thinking effort "${EFFORT_NAMES[effort]}".` };
  let trial: Bot;
  try {
    trial = trialOf(w, id, run, add);
  } catch (e) {
    return { bad: (e as Error).message };
  }
  const r = await tryModel(w.state, trial, key);
  if ('bad' in r) return { bad: direct ? reasonOf(r.bad) : explain(r.bad.text) };
  const spare = await trySpares(w, trial);
  if (spare) return { bad: spare };
  const { images } = r;
  if (key && model) w.state.secrets.set({ name: model.account }, key);
  setRun(w, id, model ? { ...run, model: { ...model, ...(images === undefined ? {} : { images }) } } : run, add);
  if (!id) mark(w, 'model-ok', String(Date.now()));
  return { images };
}
