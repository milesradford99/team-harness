// Credentials: the list of all of them, and replacing them right where they are used.
import { type Preset, tokenExpiry } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { keyNames } from '../../access-config.ts';
import { expiryWarning, UNUSED, usedBy } from '../../keys.ts';
import { ISP_KEY } from '../../line.ts';
import { accountOf } from '../accounts.ts';
import { botsOf } from '../bots.ts';
import { type Act, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { type Html, html, table, trHtml } from '../html.ts';
import { isLocal } from '../local-harness.ts';
import { kindOf, systemsOf } from '../repos.ts';
import { button, careful, field, form, more, press } from '../ui.ts';
import { block, card, empty, tag } from './parts.ts';

/** Replaces a credential right there. Used by systems, tools and the reminders of the overview. */
export function changeKey(w: Web, name: string): Html {
  const has = w.state.secrets.get(name) !== undefined;
  const hint = tr`Reminders start 14 days before it expires`;
  const date = siteOf(w, name)
    ? more(
        tr`Enter the expiry date by hand`,
        field('expires', tr`Expiry date`, { type: 'date', hint: tr`If empty, the code platform is asked. ${hint}` }),
      )
    : field('expires', tr`Expiry date`, { type: 'date', hint });
  return careful(
    has ? tr`Replace` : tr`Enter`,
    has
      ? tr`It takes effect as soon as it is saved. Revoke the old credential on its platform.`
      : tr`It takes effect as soon as it is saved.`,
    form(
      'key-set',
      tr`Saving`,
      html`<input type="hidden" name="name" value="${name}">${field('value', has ? tr`New credential` : tr`Credential`, { secret: true, required: true })}${date}<div class="end">${button(tr`Save`, 'mini')}</div>`,
    ),
  );
}

/** The expiry date of a code platform's token can be asked from the platform: which one, and on which domain. */
function siteOf(w: Web, name: string): { kind: Preset; host: string } | undefined {
  const system = systemsOf(w).find((s) => s.git && [s.keys?.read, s.keys?.write].includes(name));
  const harness = name === 'harness' ? settingsOf(w)?.harness : undefined;
  const host = harness && !isLocal(harness) ? new URL(harness).host : system?.hosts[0];
  const kind = host && kindOf(w, host);
  return kind && host && kind !== 'gitee' ? { kind, host } : undefined;
}

/** A connected system declares the credentials it needs, which may not have been entered yet. */
const declared = (w: Web, name: string) => systemsOf(w).some((s) => keyNames(s).includes(name));
/** A private key has several lines and cannot be entered in a single-line field. */
export const isPem = (w: Web, name: string) => systemsOf(w).some((s) => s.git && s.issue?.key === name);

/** Those that have to be verified again are replaced on their own pages. */
const ELSEWHERE: Record<string, Html> = {
  feishu: html`<a href="guide/feishu">${tr`Replace it in the Feishu settings`}</a>`,
  [ISP_KEY]: html`<a href="guide/line">${tr`Replace it in the network line`}</a>`,
};

/** The API key of an account is replaced on the account's page, the App Secret of the other bots on theirs (D-88). */
export function elsewhere(w: Web, name: string): Html | undefined {
  if (Object.hasOwn(ELSEWHERE, name)) return ELSEWHERE[name];
  const account = accountOf(w, name);
  if (account) return html`<a href="accounts/${name}">${trHtml`Replace it in the account "${account.name}"`}</a>`;
  const b = botsOf(w).find((x) => x.id && x.feishuKey === name);
  return b && html`<a href="bots/${b.id}">${trHtml`Replace it in the bot "${b.name}"`}</a>`;
}

/**
 * The credentials of a system or tool are replaced on its page. Those not entered yet are not listed here; the page
 * mentions them separately.
 */
export function keysCard(w: Web, names: string[]): Html | false {
  const mine = w.state.secrets.list().filter((k) => names.includes(k.name));
  if (!mine.length) return false;
  const lines = mine.map((k) => [
    html`<code>${k.name}</code>`,
    k.expires ? (expiryWarning(k) ? tag(k.expires, 'warn') : k.expires) : html`<span class="soft">–</span>`,
    changeKey(w, k.name),
  ]);
  return card(tr`Credentials`, table([tr`Name`, tr`Expiry date`, ''], lines, ''));
}

export const keysPage: View = (w): Screen => {
  const lines = w.state.secrets.list().map((k) => {
    const use = usedBy(k.name, w.state.db);
    const idle = use === UNUSED;
    const warning = expiryWarning(k);
    return [
      html`<code>${k.name}</code>`,
      idle ? html`<span class="soft">${use}</span>` : use,
      k.expires ? (warning ? tag(k.expires, 'warn') : k.expires) : html`<span class="soft">–</span>`,
      k.owner ?? '',
      html`${elsewhere(w, k.name) ?? changeKey(w, k.name)}${idle && careful(tr`Delete`, tr`This credential is not used. Deleting it cannot be undone.`, press('key-drop', tr`Delete`, { kind: 'no mini', with: { name: k.name } }))}`,
    ];
  });
  return {
    title: tr`Credentials`,
    lead: tr`All API keys, access tokens and private keys. They are only kept on this machine, and agents in the sandbox cannot read them. They are usually replaced in the bot, system or tool that uses them.`,
    at: 'keys',
    body: html`${block(table([tr`Name`, tr`Used for`, tr`Expiry date`, tr`Owner`, ''], lines, empty(tr`No credentials yet`)))}`,
  };
};

export const keyActs: Record<string, Act> = {
  'key-set': async (w, f) => {
    const { secrets } = w.state;
    const [name, value, typed] = [f.get('name'), f.get('value'), f.get('expires')];
    const old = secrets.list().find((k) => k.name === name);
    if ((!old && !declared(w, name)) || elsewhere(w, name)) return { bad: tr`The credential does not exist.` };
    const site = siteOf(w, name);
    let expires: string | undefined;
    try {
      // Asks even if a date was entered: a token the platform does not accept is not saved.
      const found = site && (await tokenExpiry(site.kind, site.host, value));
      expires = typed || found;
    } catch (e) {
      return { bad: tr`The credential was not saved. ${(e as Error).message}` };
    }
    secrets.set({ name, ...(old?.owner ? { owner: old.owner } : {}), ...(expires ? { expires } : {}) }, value);
    w.reachable.clear();
    const until = expires
      ? tr`It expires on ${expires}; reminders start 14 days before.`
      : site
        ? tr`No expiry date was found. If it has one, replace it again and enter the date by hand, or there will be no reminder.`
        : '';
    return { good: tr`The credential ${name} was saved, effective immediately. ${until}` };
  },
  'key-drop': (w, f) => {
    if (usedBy(f.get('name'), w.state.db) !== UNUSED)
      return { bad: tr`This credential is in use. Disable its platform first.` };
    return w.state.secrets.remove(f.get('name'))
      ? { good: tr`The credential was deleted.` }
      : { bad: tr`The credential does not exist.` };
  },
};
