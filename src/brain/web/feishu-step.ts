// Step three: connecting Feishu. Creates the app with one click; afterwards checks each permission, says what is
// affected by a missing one and how to add it; and identifies the current user.
import { userInfo } from 'node:os';
import {
  FEISHU_CALLBACK,
  FEISHU_EVENT,
  FEISHU_NEEDS,
  type FeishuReport,
  feishuScopesJson,
  feishuScopesPage,
} from '../../channels/index.ts';
import { plural, tr } from '../../lang/index.ts';
import { AccessHistory } from '../../policy/index.ts';
import { readPulse } from '../pulse.ts';
import {
  type Act,
  change,
  grantsOf,
  hasSandboxed,
  mark,
  type Part,
  type Screen,
  settingsOf,
  type View,
  type Visit,
  type Web,
} from './context.ts';
import { askFeishu, feishuLink, firstAdmin, hasApp, movedNote, movingNote, officeOf, reportOf } from './feishu-link.ts';
import { APP_ID, BAD_ID, manualPage, saveManual } from './feishu-manual.ts';
import { after, skip } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { finished } from './layout.ts';
import { makeLocal } from './local-harness.ts';
import { byHandActs, onward, willDo } from './setup-run.ts';
import {
  alert,
  aside,
  button,
  copy,
  face,
  field,
  form,
  head,
  more,
  next,
  out,
  poll,
  press,
  row,
  rows,
  select,
  sheet,
} from './ui.ts';

const promise = more(
  tr`The permissions needed and what they are for`,
  html`<p>${tr`Only the following permissions are requested. The contacts, documents and calendars are not accessed, and groups without the bot cannot be read.`}</p>`,
  rows(FEISHU_NEEDS.map((n) => row({ title: n.what, note: html`<code>${n.scope}</code>` }))),
);

/**
 * Feishu is in use: skipping would disconnect the bot, so it is not offered. During the installation, before it is in
 * use, it can be skipped.
 */
const inUse = (w: Web) => settingsOf(w)?.channel === 'feishu' && (finished(w) || readPulse(w.state.db) !== undefined);

function createPage(w: Web): Html {
  askFeishu(w);
  const leave = inUse(w)
    ? press('feishu-cancel', tr`Cancel and keep the current app`, { kind: 'text mini' })
    : press('terminal', tr`Skip, only use the terminal`, { kind: 'text mini' });
  return html`${head(hasApp(w) ? tr`Use another Feishu app` : tr`Connect Feishu`, tr`Once you confirm on the Feishu page, the permissions, events and long connection of the app are configured automatically${hasApp(w) ? '' : tr`, and the account that confirms becomes the first admin`}.`)}${hasApp(w) && movingNote()}
${sheet(poll('feishu-link', feishuLink(w, {} as Visit) as Html), promise)}${willDo(w)}
${aside(html`<a href="guide/feishu?with=existing">${tr`Use an existing app`}</a>`, html`<a href="guide/feishu?with=manual">${tr`Set it up by hand`}</a>`, leave)}`;
}

const existingPage = (w: Web, keep: Record<string, string>) =>
  html`${head(tr`Use an existing app`, tr`The Feishu page lists the permissions to add. They take effect once confirmed, and no App Secret has to be entered.`)}${hasApp(w) && movingNote()}
${sheet(
  w.feishu?.appId
    ? poll('feishu-link', feishuLink(w, {} as Visit) as Html)
    : form(
        'feishu-ask',
        tr`Getting the confirmation link`,
        field('app', 'App ID', {
          value: keep.app,
          placeholder: 'cli_xxxxxxxxxxxxxxxx',
          required: true,
          hint: trHtml`See <b>Credentials & Basic Info</b> of the app in the ${out('https://open.feishu.cn/app', tr`developer console`)}. Only the owner and administrators of the app can confirm.`,
        }),
        html`<div class="end">${button(tr`Continue`)}</div>`,
      ),
)}${alert('warn', trHtml`<b>Do not share one app with other programs.</b> If several programs are connected at once, Feishu sends each message to a random one of them and messages get lost.`)}${willDo(w)}
${aside(html`<a href="guide/feishu?with=new">${tr`Create a new app`}</a>`, html`<a href="guide/feishu?with=manual">${tr`Set it up by hand`}</a>`)}`;

/** Events and callbacks are not permissions, but it does not work without them either. */
function subscriptions(r: FeishuReport): { bad: Html[]; good: Html[] } {
  const line = (on: boolean | undefined, name: string, code: string, without: string) =>
    row({
      lamp: on ? 'ok' : on === undefined ? 'wait' : 'bad',
      title: html`${name}`,
      note: on
        ? ''
        : on === undefined
          ? trHtml`Cannot tell whether <code>${code}</code> is subscribed to; mention the bot with @ in a group to verify it`
          : trHtml`<code>${code}</code> is not subscribed to: ${without}`,
    });
  const all = [
    [
      r.event,
      line(r.event, tr`Event for receiving messages`, FEISHU_EVENT, tr`The bot cannot respond to any @ mention`),
    ],
    [
      r.callback,
      line(r.callback, tr`Callback of card buttons`, FEISHU_CALLBACK, tr`Clicking a card button shows an error`),
    ],
  ] as const;
  return {
    bad: all.filter(([on]) => on === false).map(([, l]) => l),
    good: all.filter(([on]) => on !== false).map(([, l]) => l),
  };
}

function me(w: Web): Html {
  const admins = grantsOf(w)
    .admins()
    .filter((a) => a.startsWith('feishu:'));
  const nameOf = new AccessHistory(w.state.db).nameOf;
  if (!admins.length) return html``;
  const names = admins.map((a) => nameOf(a)).filter((n) => !n.startsWith('feishu:'));
  const you = !names.length && admins.length === 1 && admins[0] === firstAdmin(w);
  const title = you
    ? tr`You are now the first admin`
    : tr`Admins: ${names.length ? names.join(tr`, `) : tr`${admins.length} set`}`;
  const note = you
    ? tr`This is the account that just confirmed in Feishu; the bot has sent it a private message.`
    : tr`Approvals for write access and for enabling groups are sent to the admins in a private chat.`;
  return sheet(
    html`<div class="who">${face(names[0] ?? tr`A`)}<div><b>${title}</b><p class="soft small">${note}</p></div></div>`,
  );
}

/**
 * With an app entered by hand it is not known who is installing it: they choose their name from the groups the app is
 * in, or confirm once more with a click.
 */
async function whoAreYou(w: Web): Promise<Html> {
  const office = officeOf(w);
  const groups = (await office?.groups().catch(() => [])) ?? [];
  const people = new Map<string, string>();
  const lists = await Promise.all(groups.slice(0, 20).map((g) => office?.members(g.id).catch(() => []) ?? []));
  const names = new AccessHistory(w.state.db);
  for (const p of lists.flat()) {
    people.set(p.id, p.name);
    names.remember(`feishu:${p.id}`, p.name);
  }
  const app = settingsOf(w)?.feishu?.appId ?? '';
  const pick = people.size
    ? form(
        'feishu-me',
        tr`Saving`,
        select(
          'who',
          tr`Choose your name`,
          [...people].sort((a, b) => a[1].localeCompare(b[1], 'zh')),
        ),
        html`<div class="end">${button(tr`Set as admin`)}</div>`,
      )
    : html`<p>${trHtml`Add the bot to a group you are in, then <a href="guide/feishu">refresh this page</a> to choose your name.`}</p>`;
  return sheet(
    html`<h2>${tr`Choose the first admin`}</h2><p class="soft">${tr`Admins approve write access and enable groups.`}</p>`,
    pick,
    html`<div class="aside">${press('feishu-ask', tr`Confirm who you are in Feishu`, { kind: 'text mini', busy: tr`Getting the link`, with: { app } })}</div>`,
  );
}

/**
 * Every item that was checked, missing ones first; must is how many it cannot work without. The pages of the other bots
 * use this too (D-88).
 */
export function reportRows(r: FeishuReport) {
  const line = (n: FeishuReport['needs'][number], lamp: 'ok' | 'warn' | 'bad') =>
    row({ lamp, title: n.what, note: lamp === 'ok' ? '' : html`${n.without}<br><code>${n.scope}</code>` });
  const lost = r.needs.filter((n) => !n.granted);
  const { bad, good } = subscriptions(r);
  const must = lost.filter((n) => n.must);
  const soft = lost.filter((n) => !n.must);
  return {
    must: must.length + bad.length,
    soft: soft.length,
    missing: [...must.map((n) => line(n, 'bad')), ...bad, ...soft.map((n) => line(n, 'warn'))],
    good: [...r.needs.filter((n) => n.granted).map((n) => line(n, 'ok')), ...good],
  };
}

const VERDICT = (bad: number, soft: number): [string, string] => {
  if (bad)
    return [
      tr`${bad} required ${plural(bad, 'item is', 'items are')} missing`,
      tr`Until they are added, the bot cannot receive or answer messages properly.`,
    ];
  if (soft)
    return [
      tr`Feishu is connected; adding ${soft} more ${plural(soft, 'permission')} is recommended`,
      tr`Basic use is not affected, but the features below are limited.`,
    ];
  return [tr`Feishu is connected`, tr`All permissions, events and callbacks are configured.`];
};

/**
 * Someone clicked skip under "Use another app" before: the app is still there, but the service is connected to the
 * terminal.
 */
const terminalNote = alert(
  'warn',
  tr`The app is configured, but the terminal channel is in use now, so the bot does not respond to messages in Feishu.`,
  press('feishu-use', tr`Use Feishu`, { kind: 'mini' }),
);

async function readyPage(w: Web, r: FeishuReport): Promise<Html> {
  const feishu = settingsOf(w)?.feishu as { appId: string; domain?: string };
  // Only waits for the link of this app itself: one requested under "Use another app" must not count as adding
  // permissions to this one.
  const asking = w.feishu?.appId === feishu.appId && poll('feishu-link', feishuLink(w, {} as Visit) as Html);
  const off = settingsOf(w)?.channel !== 'feishu' && terminalNote;
  if (r.problem) {
    const again = html`<div class="end">${trHtml`${press('feishu-ask', tr`Authorize again`, { busy: tr`Getting the link`, with: { app: feishu.appId } })}<a class="btn quiet" href="guide/feishu?with=new">Use another app</a>`}</div>`;
    return html`${head(tr`Cannot reach Feishu`, tr`Feishu did not accept the saved credentials of the app.`)}${off}${alert('bad', r.problem)}
${sheet(html`<p>${tr`Common reasons: the app was disabled, the App Secret was reset, or the bot feature was not added.`}</p>`, asking || again)}`;
  }
  const { must, soft, missing, good } = reportRows(r);
  const [title, lead] = VERDICT(must, soft);
  const page = feishuScopesPage(
    feishu,
    r.needs.filter((n) => !n.granted).map((n) => n.scope),
  );
  const fix = asking
    ? asking
    : html`<div class="end">${press('feishu-ask', tr`Add with one click`, { busy: tr`Getting the confirmation link`, with: { app: feishu.appId } })}</div>
${more(tr`Add them by hand on the open platform`, html`<p>${trHtml`Add the missing permissions under ${out(page, tr`Permissions & Scopes`)}; under <b>Events & Callbacks</b> set the subscription mode to the long connection (the service has to be running to save it). Then <b>create and release a new version</b> for the configuration to take effect.`}</p>${copy(feishuScopesJson())}<p>${press('feishu-look', tr`Check again`, { kind: 'quiet mini', busy: tr`Checking` })}</p>`)}`;
  const known = grantsOf(w)
    .admins()
    .some((a) => a.startsWith('feishu:'));
  return html`${head(title, lead)}${off}${movedNote(w)}${me(w)}${!known && (await whoAreYou(w))}
${missing.length > 0 && sheet(rows(missing), fix)}
${sheet(more(tr`${good.length} ${plural(good.length, 'item')} in place`, rows(good)))}
${known && !must ? next(after(w, 'feishu'), tr`Next`) : ''}
${aside(html`<span>${trHtml`${r.bot || tr`Bot`} (<code>${feishu.appId}</code>)`}</span>`, html`<a href="guide/feishu?with=new">${tr`Use another app`}</a>`)}`;
}

export const feishuStep: View = async (w, { q, keep }): Promise<Screen> => {
  const how = q.get('with');
  const screen = (body: Html): Screen => ({ title: tr`Feishu`, at: 'guide/feishu', body });
  if (how === 'manual') return screen(manualPage(w, keep));
  if (how === 'existing') return screen(existingPage(w, keep));
  if (how === 'me')
    return screen(html`${head(tr`Choose the admin`, tr`Choose your account in the new app.`)}${await whoAreYou(w)}`);
  const report = how === 'new' ? undefined : await reportOf(w);
  return screen(report ? await readyPage(w, report) : createPage(w));
};

/**
 * Confirmed on the Feishu side: during the installation it goes straight on if everything is there, and only stays on
 * this page if permissions are missing.
 */
export const feishuDone: Part = async (w, v) => {
  const now = await feishuLink(w, v);
  return 'go' in now ? { go: await onward(w) } : now;
};

export const feishuActs: Record<string, Act> = {
  ...byHandActs,
  /** Asks for a link for confirming: an empty app means creating a new one. */
  'feishu-ask': (w, f) => {
    const app = f.get('app');
    if (app && !APP_ID.test(app)) return { bad: BAD_ID, keep: { app } };
    askFeishu(w, app || undefined);
    return app && settingsOf(w)?.feishu?.appId !== app ? { go: 'guide/feishu?with=existing' } : { go: 'guide/feishu' };
  },
  'feishu-manual': saveManual,
  'feishu-cancel': (w) => {
    w.feishu?.stop.abort();
    w.feishu = undefined;
    return { go: 'guide/feishu' };
  },
  'feishu-use': (w) => {
    if (!hasApp(w)) return { bad: tr`The Feishu app is not configured yet.` };
    change(w, { channel: 'feishu' });
    mark(w, 'skip:feishu', undefined);
    return { go: 'guide/feishu', good: tr`Feishu is in use now.` };
  },
  'feishu-look': async (w) => {
    w.report = undefined;
    return { go: await onward(w) };
  },
  'feishu-me': async (w, f) => {
    const who = f.get('who');
    if (!/^on_\w+$/.test(who)) return { bad: tr`Choose a member.` };
    grantsOf(w).setAdmin(`feishu:${who}`, true);
    return { go: await onward(w), good: tr`You are an admin now.` };
  },
  terminal: async (w) => {
    if (inUse(w))
      return {
        go: 'guide/feishu',
        bad: tr`Feishu is in use, and skipping it would stop the bot from responding. To disable it, stop the service under "Service status".`,
      };
    w.feishu?.stop.abort();
    w.feishu = undefined;
    change(w, { channel: 'terminal' });
    const grants = grantsOf(w);
    grants.setAdmin(`terminal:${userInfo().username}`, true);
    if (hasSandboxed(w)) grants.open('terminal:main');
    skip(w, 'feishu');
    if (!settingsOf(w)?.harness) await makeLocal(w);
    return {
      go: after(w, 'feishu'),
      good: tr`Feishu was skipped. You can connect it at any time under "Bots" in the admin console.`,
    };
  },
};
