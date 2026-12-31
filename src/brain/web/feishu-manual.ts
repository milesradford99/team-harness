// Setting up the Feishu app by hand, for organizations that do not allow it with one click. Asks Feishu with what was
// entered first and only saves it if that passes, so a mistake does not affect the app in use.
import { type FeishuApp, FeishuOffice, feishuScopesJson, LARK_DOMAIN } from '../../channels/index.ts';
import { parseSettings } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import type { Act, Form, Web } from './context.ts';
import { hasApp, movingNote, useApp } from './feishu-link.ts';
import { type Html, html, type Part, trHtml } from './html.ts';
import { onward, willDo } from './setup-run.ts';
import { aside, button, copy, field, form, head, more, out, sheet } from './ui.ts';

type Typed = Pick<FeishuApp, 'appId' | 'appSecret' | 'domain'>;

export const APP_ID = /^cli_[0-9a-f]{16}$/i;
export const BAD_ID = tr`The App ID is not valid. It should be cli_ followed by 16 characters.`;

/**
 * App Secrets that were entered but not verified are, like the model's key, only kept in memory: often the app just has
 * not been published yet, and it need not be copied again.
 */
const typed = (w: Web, appId: string | undefined) =>
  appId && w.key?.vendor === `feishu:${appId}` ? w.key.value : undefined;

/**
 * The steps for creating an app by hand and the credentials to enter, shared by the first bot and the others; extra:
 * what else has to be filled in.
 */
export const manualSteps = (w: Web, keep: Record<string, string>, action: string, extra?: Part): Html =>
  html`<ol class="steps">
<li>${trHtml`Create a <b>custom app</b> in the ${out('https://open.feishu.cn/app', tr`developer console`)} and add <b>Bot</b> under <b>Add features</b>.`}</li>
<li>${trHtml`Under <b>Permissions & Scopes</b> choose <b>Batch import/export scopes</b> and paste the following:`}${copy(feishuScopesJson())}<p class="soft small">${tr`Reading all messages in groups is a sensitive permission and may have to be approved by an administrator of the organization.`}</p></li>
<li><p>${trHtml`Enter the app credentials from <b>Credentials & Basic Info</b>:`}</p>
${form(
  action,
  tr`Verifying`,
  extra,
  field('app', 'App ID', { value: keep.app, placeholder: 'cli_xxxxxxxxxxxxxxxx', required: true }),
  field('secret', 'App Secret', {
    secret: true,
    ...(typed(w, keep.app) ? { placeholder: tr`Entered; leave empty to keep it` } : { required: true }),
  }),
  more(
    tr`Use Lark or a self-hosted server`,
    field('domain', tr`Address of the open platform`, { value: keep.domain, placeholder: LARK_DOMAIN }),
  ),
  html`<div class="end">${button(tr`Verify and save`)}</div>`,
)}</li></ol>`;

export const manualPage = (w: Web, keep: Record<string, string>): Html =>
  html`${head(tr`Set up the Feishu app by hand`, tr`For organizations that do not allow creating an app with one click.`)}${hasApp(w) && movingNote()}
${sheet(manualSteps(w, keep, 'feishu-manual'))}${willDo(w)}
${aside(html`<a href="guide/feishu?with=new">${tr`Back to creating it with one click`}</a>`)}`;

/** Asks Feishu with the credentials entered; if they pass, hands over to save, otherwise returns why not. */
export async function tryApp(w: Web, f: Form, save: (app: Typed) => void): Promise<string | undefined> {
  const [appId, domain] = [f.get('app'), f.get('domain')];
  if (!APP_ID.test(appId)) return BAD_ID;
  const appSecret = f.get('secret') || typed(w, appId);
  if (!appSecret) return tr`Enter the App Secret.`;
  const app = { appId, ...(domain ? { domain } : {}) };
  try {
    parseSettings({ channel: 'terminal', direct: {}, feishu: app });
  } catch (e) {
    return (e as Error).message;
  }
  w.key = { vendor: `feishu:${appId}`, value: appSecret };
  const { problem } = await new FeishuOffice({ ...app, appSecret }).report();
  if (problem) return tr`The settings were not saved because Feishu cannot be reached: ${problem}`;
  try {
    save({ ...app, appSecret });
  } catch (e) {
    return (e as Error).message;
  }
  w.key = undefined;
  return undefined;
}

export const saveManual: Act = async (w, f) => {
  const bad = await tryApp(w, f, (app) => useApp(w, app));
  if (bad) return { bad, keep: f.keep('app', 'domain'), go: 'guide/feishu?with=manual' };
  w.feishu?.stop.abort();
  w.feishu = undefined;
  return { go: await onward(w) };
};
