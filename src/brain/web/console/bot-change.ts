// After something is chosen in a menu (D-116, bot-menu.ts): everything else stays the same, it is only switched after
// being verified, and if that fails it says why and what is in use stays.
import {
  type Accounts,
  AGENT_EFFORTS,
  AGENT_NAMES,
  type AgentKind,
  type Bot,
  EFFORT_NAMES,
  type RunSettings,
} from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { chosenEffort, chosenModel, chosenWindow, withModel } from '../../models.ts';
import { loginIn, loginNow } from '../account-form.ts';
import { accountOf, accountsOf } from '../accounts.ts';
import { anyIn, runOf, tryRun } from '../bot-edit.ts';
import { badName, botTitle, GONE, renameBot } from '../bots.ts';
import type { Act, Form, Reply, Web } from '../context.ts';
import { effortIn } from '../effort.ts';
import { OTHER } from '../model-choice.ts';
import { windowIn, windowName } from '../window.ts';
import { agentOf } from './bot-menu.ts';
import { goDirect, keptDirect, withKey, withLogin } from './bot-run.ts';

/** Names the bot, since the list shows several at once. */
const said = (w: Web, b: Bot, r: Reply, what: string, good: string): Reply => ({
  ...r,
  ...(r.good ? { good: tr`The bot "${botTitle(w, b.id)}": ${good}` } : {}),
  ...(r.bad
    ? {
        bad: tr`The bot "${botTitle(w, b.id)}": the ${what} was not changed. ${r.bad.replace(/^(?:配置未保存。|The settings were not saved\. )/, '')}`,
      }
    : {}),
});

async function tried(w: Web, b: Bot, run: RunSettings): Promise<Reply> {
  const r = await tryRun(w, b.id, run);
  return 'bad' in r ? r : { good: tr`changed` };
}

const setAgent: Act = async (w, f) => {
  const b = anyIn(w, f);
  const agent = f.get('agent') as AgentKind;
  if (!b || !Object.hasOwn(AGENT_NAMES, agent)) return GONE;
  const good = tr`the agent is now ${AGENT_NAMES[agent]}, verified.`;
  const run = runOf(w, b.id);
  if (run.model) {
    // If the new agent does not have this thinking effort, the default is used.
    const { effort, ...model } = run.model;
    const same = effort && AGENT_EFFORTS[agent].includes(effort) ? { effort } : {};
    return said(w, b, await tried(w, b, { ...run, agent, model: { ...model, ...same } }), tr`agent`, good);
  }
  // Each has different accounts, models and levels: uses the first registered account, or asks to sign in if there is
  // none.
  const { account, add } = loginIn(w, agent, loginNow(accountsOf(w), agent, undefined));
  const direct = { ...keptDirect(b), ...(account ? { account } : {}) };
  return said(w, b, await goDirect(w, b, { agent, direct }, add), tr`agent`, good);
};

const setAccount: Act = async (w, f) => {
  const b = anyIn(w, f);
  if (!b) return GONE;
  const run = runOf(w, b.id);
  const asked = f.get('account');
  const done = (id: string | undefined, add: Accounts = {}) =>
    tr`the account is now "${(id && (add[id] ?? accountOf(w, id))?.name) || tr`this machine's login`}", verified.`;
  if (run.model) {
    if (accountOf(w, asked)?.type !== 'key') return { bad: tr`This account does not exist. Choose again.` };
    return said(w, b, await tried(w, b, { ...run, model: withKey(run.model, asked) }), tr`account`, done(asked));
  }
  const agent = agentOf(b);
  const { account, add } = loginIn(w, agent, asked);
  return said(w, b, await goDirect(w, b, withLogin(run, agent, account), add), tr`account`, done(account, add));
};

/** Changes whichever fields the form has and keeps the rest. Returns the new way to run and how to say it. */
function retuned(run: RunSettings, f: Form): { run: RunSettings; what: string; good: string } | undefined {
  const has = (name: string) => f.all(name).length > 0;
  const [name = '', effort, context] = [chosenModel(run), chosenEffort(run), chosenWindow(run)];
  const how = { ...(effort ? { effort } : {}), ...(context ? { context } : {}) };
  if (has('effort')) {
    const { effort: _, ...rest } = how;
    const to = effortIn(f);
    const good = tr`the thinking effort is now ${to.effort ? EFFORT_NAMES[to.effort] : tr`default`}`;
    return { run: withModel(run, name, { ...rest, ...to }), what: tr`thinking effort`, good };
  }
  if (has('context')) {
    const { context: _, ...rest } = how;
    const to = windowIn(f);
    const good = tr`the context window is now ${to.context ? ` ${windowName(to.context)} token` : tr`default`}`;
    return { run: withModel(run, name, { ...rest, ...to }), what: tr`context window`, good };
  }
  const asked = f.get(OTHER) || f.get('model');
  // Only those in direct mode can leave out the model.
  if (!asked && (run.model || has(OTHER))) return undefined;
  const good = tr`the model is now ${asked ? ` ${asked}` : tr`chosen by the agent's own settings`}`;
  return { run: withModel(run, asked, how), what: tr`model`, good };
}

const setModel: Act = async (w, f) => {
  const b = anyIn(w, f);
  if (!b) return GONE;
  const to = retuned(runOf(w, b.id), f);
  if (!to) return { bad: tr`Choose or enter a model.` };
  return said(w, b, await tried(w, b, to.run), to.what, tr`${to.good}, verified.`);
};

export const changeActs: Record<string, Act> = {
  'bot-agent': setAgent,
  'bot-account': setAccount,
  'bot-model': setModel,
  'bot-name': (w, f) => {
    const b = anyIn(w, f);
    if (!b) return GONE;
    const name = f.get('title');
    const bad = badName(w, name, b);
    if (bad) return { bad };
    renameBot(w, b.id, name);
    return { good: tr`The name was saved.` };
  },
};
