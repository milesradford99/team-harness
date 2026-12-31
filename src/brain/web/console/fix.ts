// How to handle each result of the checks: a button or a form if it can be done right there, otherwise opens what has
// the problem (D-117).
import { type Check, isLogin } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { accountOf } from '../accounts.ts';
import { botsOf } from '../bots.ts';
import type { Web } from '../context.ts';
import { FIRST } from '../data.ts';
import { type Html, html } from '../html.ts';
import { button, careful, field, form, press } from '../ui.ts';
import { changeKey, elsewhere, isPem } from './keys.ts';

/** Replaces an account's API key right there, verified with this model. */
export const accountKey = (account: string, model: string) =>
  careful(
    tr`Replace the API key`,
    tr`It takes effect at once after the verification.`,
    form(
      'account-key',
      tr`Verifying, up to 1 minute`,
      html`<input type="hidden" name="account" value="${account}"><input type="hidden" name="name" value="${model}">`,
      field('key', tr`New API key`, { secret: true, required: true }),
      html`<div class="end">${button(tr`Verify and replace`, 'mini')}</div>`,
    ),
  );

const link = (href: string, text = tr`Handle it`) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;
const quiet = { kind: 'quiet mini' };

function account(w: Web, id: string): Html {
  if (isLogin(accountOf(w, id)))
    return press('account-login', tr`Sign in again`, {
      ...quiet,
      busy: tr`Getting the sign-in link`,
      with: { account: id },
    });
  const model = botsOf(w).find((b) => b.settings.model?.account === id)?.settings.model;
  return model ? accountKey(id, model.name) : link(`accounts/${id}`);
}

const HANDLE: Record<NonNullable<Check['at']>, (w: Web, who: string) => Html> = {
  bot: (_, id) => link(`bots/${id || FIRST}`),
  feishu: (_, bot) =>
    press('bot-ask', tr`Authorize again`, { ...quiet, busy: tr`Getting the confirmation link`, with: { bot } }),
  account,
  harness: () => link('guide/harness'),
  code: () => link('guide/code'),
  system: (_, name) => link(`systems/${name}`),
  login: (_, name) => press('tool-login', tr`Sign in again`, { ...quiet, busy: tr`Connecting`, with: { name } }),
  key: (w, name) => elsewhere(w, name) ?? (isPem(w, name) ? link('guide/code') : changeKey(w, name)),
  people: () => link('people'),
  service: () => press('restart', tr`Start the service`, { ...quiet, busy: tr`Starting` }),
  environment: () => press('environment-retry', tr`Retry now`, quiet),
};

export const handle =
  (w: Web) =>
  ({ at, who = '' }: Check): Html | undefined =>
    at && HANDLE[at](w, who);
