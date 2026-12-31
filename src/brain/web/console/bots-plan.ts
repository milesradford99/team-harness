// When changing several bots at once (D-116): whether, why and how each one changes; nothing is verified or saved yet.
// The page and buttons are in bots-many.ts.
import { AGENT_NAMES, type Bot, LOGIN_NAMES, LOGIN_OF, type RunSettings } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { chosenEffort, chosenModel, chosenWindow, withModel } from '../../models.ts';
import { MACHINE } from '../account-form.ts';
import { accountOf } from '../accounts.ts';
import { runOf, tryRun } from '../bot-edit.ts';
import { settingsOf, type Web } from '../context.ts';
import { tryLine } from '../line-switch.ts';
import { accountNow, agentOf, modelName } from './bot-menu.ts';
import { withKey, withLogin } from './bot-run.ts';
import type { What } from './bots-pick.ts';

/** What to change to. name: the model that changes together with the key of another provider. */
export interface Goal {
  what: What;
  to: string;
  name: string;
}
/** Whether a bot changes: if not, the reason; if so, from is the present value and run returns why it failed. */
export type Step =
  { b: Bot; skip: string } | { b: Bot; from: string; needsModel?: boolean; run: () => Promise<string | undefined> };

const ran = async (w: Web, b: Bot, run: RunSettings) => {
  const r = await tryRun(w, b.id, run);
  return 'bad' in r ? r.bad : undefined;
};

function accountStep(w: Web, b: Bot, { to, name }: Goal): Step {
  const a = accountOf(w, to);
  const run = runOf(w, b.id);
  const from = accountNow(w, b).name;
  const used = { b, skip: tr`it already uses this account` };
  if (run.model) {
    if (a?.type !== 'key') return { b, skip: tr`sandbox mode can only use API keys` };
    if (run.model.account === to) return used;
    const old = accountOf(w, run.model.account);
    const needsModel = old?.type !== 'key' || old.url !== a.url;
    const model = needsModel ? { account: to, name } : withKey(run.model, to);
    return { b, from, needsModel, run: () => ran(w, b, { ...run, model }) };
  }
  const agent = agentOf(b);
  const type = LOGIN_OF[agent];
  if (!type) return { b, skip: tr`${AGENT_NAMES[agent]} always uses this machine's login` };
  if (a?.type === 'key') return { b, skip: tr`direct mode cannot use API keys` };
  if (a && a.type !== type) return { b, skip: tr`${AGENT_NAMES[agent]} can only use a ${LOGIN_NAMES[type]}` };
  const account = a ? to : undefined;
  if (run.direct?.account === account) return used;
  return { b, from, run: () => ran(w, b, withLogin(run, agent, account)) };
}

function modelStep(w: Web, b: Bot, { to }: Goal): Step {
  const run = runOf(w, b.id);
  if (chosenModel(run) === to) return { b, skip: tr`it already uses this model` };
  const [effort, context] = [chosenEffort(run), chosenWindow(run)];
  const how = { ...(effort ? { effort } : {}), ...(context ? { context } : {}) };
  return { b, from: modelName(b), run: () => ran(w, b, withModel(run, to, how)) };
}

function lineStep(w: Web, b: Bot, { to }: Goal): Step {
  const on = to === 'on';
  if ((b.settings.line !== undefined) === on) return { b, skip: on ? tr`it is already on` : tr`it is already off` };
  return { b, from: on ? tr`Off` : tr`On`, run: () => tryLine(w, b, on) };
}

const STEPS = { account: accountStep, model: modelStep, line: lineStep };
export const stepsOf = (w: Web, bots: Bot[], goal: Goal): Step[] => bots.map((b) => STEPS[goal.what](w, b, goal));

/** What the address or form says; if it does not make sense, it counts as not chosen yet. */
export function goalIn(w: Web, what: What, get: (name: string) => string): Goal | undefined {
  const to = get(what);
  const ok = {
    account: to === MACHINE || accountOf(w, to) !== undefined,
    model: to !== '',
    line: ['on', 'off'].includes(to) && settingsOf(w)?.line !== undefined,
  };
  return ok[what] ? { what, to, name: get('name') } : undefined;
}

export const accountName = (w: Web, id: string) => accountOf(w, id)?.name ?? tr`This machine's login`;
export function saying(w: Web, { what, to }: Goal): { title: string; did: string; not: string } {
  if (what === 'line')
    return to === 'on'
      ? { title: tr`Turn on the network line`, did: tr`turned on`, not: tr`not turned on` }
      : { title: tr`Turn off the network line`, did: tr`turned off`, not: tr`not turned off` };
  const title = what === 'model' ? tr`Change to the model ${to}` : tr`Change to "${accountName(w, to)}"`;
  return { title, did: tr`changed`, not: tr`not changed` };
}
