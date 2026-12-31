// Model providers: the address, how to authenticate and how to get an API key. Shared by the places where an API key is
// added.
import { idleProxy, type KeyAccount } from '../../config/index.ts';
import { sentences, tr } from '../../lang/index.ts';
import type { Form } from './context.ts';
import { type Html, html, trHtml } from './html.ts';
import { field, more, out, select } from './ui.ts';

interface Vendor {
  name: string;
  tag: string;
  url: string;
  auth: KeyAccount['auth'];
  /** What is suggested the first time, the first one being the default. The list afterwards comes from the provider. */
  models: string[];
  /** How to get an API key. */
  how: Html;
}

export const VENDORS: Record<string, Vendor> = {
  anthropic: {
    name: 'Anthropic',
    tag: tr`The official Claude API`,
    url: 'https://api.anthropic.com',
    auth: 'x-api-key',
    models: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'],
    how: trHtml`In the ${out('https://platform.claude.com/settings/keys', tr`Claude Console`)}, click <b>Create Key</b> and then copy the API key, which starts with <code>sk-ant-</code>. The API key is only shown once.`,
  },
  ark: {
    name: tr`Volcengine Ark`,
    tag: 'Agent Plan',
    url: 'https://ark.cn-beijing.volces.com/api/plan',
    auth: 'x-api-key',
    models: ['deepseek-v4.1-flash'],
    how: trHtml`Activate Agent Plan in the ${out('https://console.volcengine.com/ark', tr`Ark console`)}, then create an API key under <b>API Key management</b> and copy it. The model has to be one the plan supports.`,
  },
  deepseek: {
    name: 'DeepSeek',
    tag: tr`Official API`,
    url: 'https://api.deepseek.com/anthropic',
    auth: 'bearer',
    models: [],
    how: trHtml`Create an API key on the ${out('https://platform.deepseek.com/api_keys', tr`DeepSeek platform`)} and copy it. The names of the available models are in the ${out('https://api-docs.deepseek.com/zh-cn/guides/anthropic_api', tr`official documentation`)}.`,
  },
  other: {
    name: tr`Other`,
    tag: tr`Compatible with the Anthropic API`,
    url: '',
    auth: 'x-api-key',
    models: [],
    how: trHtml`The provider needs to offer an API compatible with Anthropic Messages, which its documentation often calls "Claude Code integration". Get the API address, the name of the model and the API key from its documentation.`,
  },
};

/** Which provider this address belongs to. */
export const vendorOf = ({ url }: Pick<KeyAccount, 'url'>) =>
  Object.entries(VENDORS).find(([, v]) => v.url === url)?.[0] ?? 'other';
/** What a new account is called at first: the name of the provider if it is known, otherwise the host name. */
export const vendorNamed = (id: string, url: string): string => {
  const v = VENDORS[id];
  return v && v.url === url ? v.name : URL.canParse(url) ? new URL(url).host : tr`API key`;
};

/** A row for choosing the provider; href is where to go after choosing one. */
export const chooser = (picked: string, href: (id: string) => string) =>
  html`<nav class="pick" aria-label="${tr`Model provider`}">${Object.entries(VENDORS).map(([id, v]) => html`<a href="${href(id)}"${id === picked && html` aria-current="true"`}>${v.name}<small>${v.tag}</small></a>`)}</nav>`;

interface Fill {
  keep: Record<string, string>;
  /** An API key that was just entered but not verified yet is still there. */
  typed: boolean;
}

/**
 * What to fill in when adding the API key of a provider. The name of the model is for verifying it, and the bot uses it
 * as well.
 */
export function vendorSteps(id: string, { keep, typed }: Fill): Html {
  const v = VENDORS[id] ?? (VENDORS.other as Vendor);
  const where = html`${field('url', tr`API address`, { value: keep.url ?? v.url, placeholder: 'https://…', required: true, hint: tr`Without the /v1 at the end` })}${select(
    'auth',
    tr`Authentication`,
    [
      ['x-api-key', 'x-api-key'],
      ['bearer', 'Authorization: Bearer'],
    ],
    keep.auth || v.auth,
  )}`;
  const name = field('name', tr`Model name`, { value: keep.name ?? v.models[0], choices: v.models, required: true });
  const placeholder = typed ? tr`Entered; leave empty to keep it` : tr`Paste the API key`;
  return html`<input type="hidden" name="with" value="${id}"><ol class="steps"><li>${v.how}<p class="soft small">${tr`It is best to create a separate API key for Team Harness, which makes it easier to see its usage and to replace it.`}</p></li>
<li>${field('key', tr`API key`, { secret: true, placeholder, required: !typed })}
${name}${id === 'other' ? where : more(tr`API address`, where)}</li></ol>`;
}

/** The service entered in the form. */
export const serviceIn = (f: Form): Pick<KeyAccount, 'url' | 'auth'> => ({
  url: f.get('url').replace(/\/+$/, ''),
  auth: f.get('auth') as KeyAccount['auth'],
});

/** Whether it can see images (D-74), said after the result of the verification. */
export const sight = (images: boolean | undefined) =>
  images
    ? tr`It supports images.`
    : images === false
      ? tr`It does not support images: they are not sent to the model, and the agent describes things in words instead.`
      : tr`Whether it supports images could not be confirmed, so it is treated as not supporting them. Verify it again later.`;

const proxyTip = () => {
  const tip = idleProxy();
  return tip ? tr`${tip}.` : '';
};

/** Says what the reason may be before what the provider returned. */
export function explain(text: string): string {
  const status = /(?:返回|returned) (\d{3})/.exec(text)?.[1];
  const why =
    {
      '401': tr`The API key is invalid or incomplete.`,
      '403': tr`The API key may not use this model.`,
      '404': tr`The API address or the name of the model is wrong.`,
      '429': tr`The quota is used up, or there were too many requests.`,
    }[status ?? ''] ??
    (/网络线路|network line/i.test(text)
      ? tr`The network line has a problem; check it under "Network line" first.`
      : /无法连接|cannot connect/i.test(text)
        ? sentences(tr`The model service cannot be reached. Check the API address and the network.`, proxyTip())
        : '');
  return sentences(why, tr`The provider returned: ${/"message":\s*"([^"]+)"/.exec(text)?.[1] ?? text}`);
}
