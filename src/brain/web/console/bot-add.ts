// Adds a bot (D-88): enter a name and confirm once in Feishu; if the organization does not allow that, enter the app's
// credentials by hand. It starts with the first bot's settings, which can be changed afterwards.

import { tr } from '../../../lang/index.ts';
import { anyIn, anyOf, hrefOf } from '../bot-edit.ts';
import { addBot, badName, botTitle, GONE, otherOf, renewApp } from '../bots.ts';
import { type Act, type Part, type Reply, type Screen, settingsOf, type Visit, type Web } from '../context.ts';
import { follow, progress, useApp, waitingFor } from '../feishu-link.ts';
import { APP_ID, BAD_ID, manualSteps, tryApp } from '../feishu-manual.ts';
import { groupsOf, joinedNote, joinGroups } from '../groups-list.ts';
import { html, trHtml } from '../html.ts';
import { alert, button, field, form, later, more, poll, press, sheet, waiting } from '../ui.ts';
import { RISK } from './bot-run.ts';

const ADD = 'bots/add';

/** Asks Feishu for a confirmation link: id adds permissions to an existing bot; without it a new one is created. */
function ask(w: Web, name: string, id?: string, groups: string[] = []) {
  if (waitingFor(w.bot, id) && w.bot?.name === name && w.bot.groups.join() === groups.join()) return;
  w.bot?.stop.abort();
  const job: NonNullable<Web['bot']> = { appId: id, name, groups, stop: new AbortController() };
  w.bot = job;
  // The number of the first one is not stored with the bot; it is recognized by its app.
  const first = id !== undefined && anyOf(w, undefined)?.settings.feishu?.appId === id;
  void follow(job, name, async (app) => {
    const old = id ? otherOf(w, id) : undefined;
    if (first) useApp(w, app);
    else if (old) renewApp(w, old, app);
    else {
      addBot(w, name, app);
      job.joining = true;
      job.said = await enterGroups(w, app.appId, groups);
    }
    job.done = hrefOf(first ? undefined : app.appId);
  });
}
/**
 * Joins the chosen groups after adding. If some fail, the bot is still added, and it can be tried again on the bot's
 * page.
 */
async function enterGroups(w: Web, app: string, groups: string[]): Promise<Pick<Reply, 'good' | 'bad'>> {
  if (!groups.length) return { good: tr`Added.` };
  try {
    const { good, bad } = joinedNote(w, app, await joinGroups(w, app, groups));
    return {
      good: tr`Added. ${good ?? ''}`,
      ...(bad ? { bad: tr`${bad} When that is solved, retry under "Groups" below.` } : {}),
    };
  } catch (e) {
    return { good: tr`Added.`, bad: tr`Cannot join the groups: ${(e as Error).message}. Retry under "Groups" below.` };
  }
}

/** Which bot permissions are being added for; goes back to its page. */
const pageOf = (w: Web, app: string) => hrefOf(otherOf(w, app) ? app : undefined);

/** What is being waited for, shared by the page for adding and the bot's page. */
export const botLink: Part = (w) => {
  const job = w.bot;
  if (!job) return { go: 'bots' };
  if (job.done) return { go: job.done, ...job.said };
  return job.joining ? waiting(tr`Joining the groups`) : progress(job, 'bot-retry');
};

const naming = (keep: Record<string, string>) =>
  field('name', tr`Name`, {
    value: keep.name,
    placeholder: tr`such as Code assistant`,
    required: true,
    hint: tr`Used as the name of the Feishu app, and shown in the admin console and on approval cards.`,
  });

/** Which groups to use it in; available with both ways of adding. */
const wanted = (keep: Record<string, string>) =>
  html`<label class="f">${tr`Groups to use it in`}<span class="hint">${tr`It joins and is enabled in them automatically. The content of the groups is sent to the model provider of this bot. You can also choose later.`}</span></label>${later(`bot-add-groups?on=${encodeURIComponent(keep.group ?? '')}`, tr`Reading the list of groups from Feishu`)}`;

/** Only groups that already have a bot can be chosen: that one adds the new one. */
export const addGroups: Part = async (w, { q }) => {
  const on = (q.get('on') ?? '').split(',');
  const all = await groupsOf(w).catch((e: Error) => e);
  if (all instanceof Error)
    return alert('warn', tr`Cannot read the list of groups: ${all.message}. You can choose them after adding.`);
  if (!all.length)
    return html`<p class="soft small">${tr`The bots are in no groups yet. After adding it, you can add it to a group in the group's settings in Feishu.`}</p>`;
  return html`<ul class="list">${all.map(
    (g) =>
      html`<li><label class="tick"><input type="checkbox" name="group" value="${g.id}"${g.external && html` disabled`}${!g.external && on.includes(g.id) && html` checked`}>${g.name}</label>${g.external && html`<span class="r soft small">${tr`External group; the bot does not respond there`}</span>`}</li>`,
  )}</ul>`;
};

export function addPage(w: Web, { keep }: Visit): Screen {
  if (w.bot?.done || w.bot?.appId) w.bot = undefined;
  const job = w.bot;
  // It runs with the first bot's settings, so if that one is in direct mode, the new one is too from the start.
  const risky = settingsOf(w)?.direct !== undefined;
  const link = job && html`<h2>${trHtml`Create "${job.name}"`}</h2>${poll('bot-link', progress(job, 'bot-retry'))}`;
  const first = form(
    'bot-new',
    tr`Getting the confirmation link`,
    naming(keep),
    wanted(keep),
    html`<div class="end">${button(risky ? tr`Accept the risk and create the Feishu app` : tr`Create the Feishu app`)}</div>`,
  );
  return {
    title: tr`Add a bot`,
    at: 'bots',
    up: ['bots', tr`Bots`],
    lead: tr`It starts with the agent, model and mode of the first bot, which you can change in the next step.`,
    body: html`${risky && alert('warn', trHtml`<b>The new bot will also run in direct mode.</b> ${RISK}`)}${sheet(job ? html`${link}<div class="aside">${press('bot-cancel', tr`Cancel`, { kind: 'text mini' })}</div>` : first)}
${!job && sheet(more(tr`Set up the Feishu app by hand`, html`<p class="soft">${tr`For organizations that do not allow creating an app with one click. Every bot needs an app of its own.`}</p>${manualSteps(w, keep, 'bot-manual', html`${naming(keep)}${wanted(keep)}`)}`))}`,
  };
}

export const addActs: Record<string, Act> = {
  'bot-new': (w, f) => {
    const name = f.get('name');
    const bad = badName(w, name);
    if (bad) return { go: ADD, bad, keep: { name, group: f.all('group').join() } };
    ask(w, name, undefined, f.all('group'));
    return { go: ADD };
  },
  'bot-manual': async (w, f) => {
    const keep = { ...f.keep('name', 'app', 'domain'), group: f.all('group').join() };
    const name = f.get('name');
    const bad = badName(w, name) ?? (await tryApp(w, f, (app) => addBot(w, name, app)));
    if (bad) return { go: ADD, bad, keep };
    const app = f.get('app');
    return { go: hrefOf(app), ...(await enterGroups(w, app, f.all('group'))) };
  },
  /** The link expired, or Feishu refused: asks again as before. */
  'bot-retry': (w) => {
    const job = w.bot;
    if (!job) return { go: 'bots' };
    ask(w, job.name, job.appId, job.groups);
    return { go: job.appId ? pageOf(w, job.appId) : ADD };
  },
  'bot-cancel': (w) => {
    w.bot?.stop.abort();
    w.bot = undefined;
    return { go: 'bots' };
  },
  /** Adds permissions to an existing bot, or authorizes it again after its App Secret was reset. */
  'bot-ask': (w, f) => {
    const b = anyIn(w, f);
    const app = b?.settings.feishu?.appId;
    if (!b || !app) return GONE;
    if (!APP_ID.test(app)) return { bad: BAD_ID };
    ask(w, botTitle(w, b.id), app);
    return { go: hrefOf(b.id) };
  },
};
