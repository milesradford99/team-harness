// A bot's backup accounts (D-105): which one to use when the quota is used up, whether to ask first or switch
// automatically, which one is in use, and switching right away.
// A switch takes effect at once; adding and removing accounts and how to switch are in the configuration, which the
// service then takes up.

import type { Bot } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { shortClock } from '../../../session/index.ts';
import { type AccountPick, pickOf } from '../../account-pick.ts';
import { tryModel } from '../../models.ts';
import { claudeAccounts } from '../../own-login.ts';
import { reasonOf } from '../../repairs.ts';
import { cliUser } from '../../state.ts';
import { accountOf, accountsOf } from '../accounts.ts';
import { hrefOf, runOf, setRun } from '../bot-edit.ts';
import { botsOf, GONE } from '../bots.ts';
import { type Act, type Form, type Reply, unapplied, type Web } from '../context.ts';
import { type Html, html, trHtml } from '../html.ts';
import { withAccount } from '../spares.ts';
import { alert, button, form, press, row, rows, select } from '../ui.ts';
import { ADD } from './account-add.ts';
import { card, pad } from './parts.ts';

const ASK = 'ask';
const AUTO = 'auto';
const HOW: Record<typeof ASK | typeof AUTO, string> = {
  [ASK]: tr`Ask the admins in a private message and switch after confirmation`,
  [AUTO]: tr`Switch automatically without asking`,
};

/** Has to be visible wherever it is set: whether this is allowed is for whoever runs the service to confirm. */
const TERMS = tr`Switching between subscription accounts may be restricted by the provider's terms; make sure you comply with them first. The conversation is sent to the account it switches to, so keep the data settings of the accounts the same.`;

const nameOf = (w: Web, id: string) => accountOf(w, id)?.name ?? id;

/** The row of an account: whether it works now and what can be done. */
function accountRow(w: Web, pick: AccountPick, id: string, at: number): Html {
  const spent = pick.spent(id);
  const using = pick.now === id;
  const go = { bot: pick.bot ?? '', account: id };
  const act = (name: string, label: string, busy = tr`Saving`) =>
    press(name, label, { kind: 'quiet mini', busy, with: go });
  const state = using ? tr`in use` : spent ? tr`quota used up, resets at ${shortClock(spent.resetsAt)}` : tr`available`;
  return row({
    lamp: spent ? 'warn' : using ? 'ok' : 'wait',
    title: html`<a href="accounts/${id}">${nameOf(w, id)}</a>`,
    note: tr`${at ? tr`Backup ${at}` : tr`First choice`}, ${state}`,
    action: html`${!using && !spent && act('spare-use', tr`Switch now`, tr`Switching`)} ${at > 1 && act('spare-up', tr`Move up`)} ${at > 0 && act('spare-drop', tr`Remove`)}`,
  });
}

const none = (w: Web) =>
  claudeAccounts(accountsOf(w)).length > 1
    ? html`<p class="soft small">${tr`There are no other Claude accounts to add.`}</p>`
    : html`<p class="soft small">${trHtml`Another Claude account is needed before one can be a backup. <a href="${ADD}">Add an account</a>`}</p>`;

/** Only bots in direct mode with a registered Claude account have this block. */
export function sparesCard(w: Web, bot: Bot): Html | undefined {
  const pick = pickOf(w.state.db, bot);
  if (!pick) return undefined;
  const which = html`<input type="hidden" name="bot" value="${bot.id ?? ''}">`;
  const left = claudeAccounts(accountsOf(w)).filter(([id]) => !pick.all.includes(id));
  const add = left.length
    ? form(
        'spare-add',
        tr`Verifying, up to 3 minutes`,
        which,
        select('account', tr`Add a backup account`, left),
        html`<div class="end">${button(tr`Verify and add`, 'quiet')}</div>`,
      )
    : none(w);
  const how = form(
    'spare-how',
    tr`Saving`,
    which,
    select('how', tr`When the quota is used up`, Object.entries(HOW), pick.auto ? AUTO : ASK),
    html`<div class="end">${button(tr`Save`, 'quiet')}</div>`,
  );
  const model = bot.settings.direct?.model
    ? add
    : html`<p class="soft small">${tr`Set the name of the model before adding a backup account: the default model may differ between accounts.`}</p>`;
  const about = pad(
    html`<p class="soft small">${tr`When the quota of the first choice is used up, a backup account continues the conversation with the same model and thinking effort. Once the first choice resets, new threads use it again automatically.`}</p>`,
    alert('warn', TERMS),
  );
  const list = pick.holds && rows(pick.all.map((id, i) => accountRow(w, pick, id, i)));
  return card(tr`Backup accounts`, html`${about}${list}${pad(pick.holds && how, model)}`);
}

/** Which bot the form is about; empty is the first. */
function botOf(w: Web, f: Form): { bot: Bot; pick: AccountPick; go: string } | undefined {
  const id = f.get('bot') || undefined;
  const bot = botsOf(w).find((b) => b.id === id);
  const pick = bot && pickOf(w.state.db, bot);
  return pick && { bot, pick, go: hrefOf(id) };
}

function save(w: Web, { id }: Bot, spares: readonly string[], auto: boolean) {
  const run = runOf(w, id);
  const { spares: _, autoSwitch: _auto, ...own } = run.direct ?? {};
  const direct = { ...own, ...(spares.length ? { spares: [...spares], ...(auto ? { autoSwitch: true } : {}) } : {}) };
  setRun(w, id, { ...run, direct });
}

const add: Act = async (w, f): Promise<Reply> => {
  const found = botOf(w, f);
  if (!found) return GONE;
  const { bot, pick, go } = found;
  const id = f.get('account');
  if (accountOf(w, id)?.type !== 'claude' || pick.all.includes(id))
    return { go, bad: tr`Choose another Claude account.` };
  if (!bot.settings.direct?.model) return { go, bad: tr`Set the name of the model first.` };
  const r = await tryModel(w.state, withAccount(bot, id));
  if ('bad' in r) return { go, bad: tr`The backup account was not added. ${reasonOf(r.bad)}` };
  save(w, bot, [...pick.spares, id], pick.auto);
  return { go, good: tr`The backup account "${nameOf(w, id)}" was verified and added.` };
};

/** Changes the order of the backup accounts and which ones are kept. */
const edit =
  (to: (spares: string[], id: string) => string[], good: string): Act =>
  (w, f) => {
    const found = botOf(w, f);
    if (!found) return GONE;
    const { bot, pick, go } = found;
    save(w, bot, to([...pick.spares], f.get('account')), pick.auto);
    return { go, good: good };
  };

export const spareActs: Record<string, Act> = {
  'spare-add': add,
  'spare-drop': edit((all, id) => all.filter((x) => x !== id), tr`The backup account was removed.`),
  'spare-up': edit((all, id) => {
    const i = all.indexOf(id);
    return i < 1 ? all : [...all.slice(0, i - 1), id, ...all.slice(i - 1).filter((x) => x !== id)];
  }, tr`The order was changed.`),
  'spare-how': (w, f) => {
    const found = botOf(w, f);
    if (!found) return GONE;
    save(w, found.bot, found.pick.spares, f.get('how') === AUTO);
    return { go: found.go, good: tr`Saved.` };
  },
  'spare-use': (w, f) => {
    const found = botOf(w, f);
    if (!found) return GONE;
    const { pick } = found;
    // If clicked on the overview, stays on the overview.
    const go = f.get('here') ? '' : found.go;
    const id = f.get('account');
    if (unapplied(w))
      return { go, bad: tr`There are changes that are not in effect yet. The account can be switched once they are.` };
    if (!pick.all.includes(id)) return { go, bad: tr`This account is not a backup account of this bot.` };
    if (pick.spent(id)) return { go, bad: tr`The quota of this account is used up. Choose another one.` };
    pick.use(id, cliUser());
    return {
      go,
      good: tr`Switched to the account "${nameOf(w, id)}", effective immediately. Running tasks are not affected.`,
    };
  },
};
