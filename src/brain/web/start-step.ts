// The last step of the wizard: does the rest automatically (setup-run.ts), then it is time to say the first sentence in
// Feishu. The page updates by itself, and with the first answer the installation is complete.

import { tr } from '../../lang/index.ts';
import type { PastTurn } from '../../session/index.ts';
import { beginTour } from './console/tour.ts';
import { type Act, mark, marks, type Part, type Screen, settingsOf, type View, type Web } from './context.ts';
import { turnsOf } from './data.ts';
import { enter, groupRows, groupsOf } from './groups-list.ts';
import { stepsOf } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { finished } from './layout.ts';
import { serviceOf, startCommand } from './running.ts';
import { byHand, carryOn, DONE, firstGroup, GROUP_NAME, stageOf, usePrivateChat, useService } from './setup-run.ts';
import {
  alert,
  aside,
  button,
  copy,
  field,
  form,
  head,
  later,
  more,
  poll,
  press,
  row,
  rows,
  sheet,
  waiting,
} from './ui.ts';

/** What the earlier steps still lack; without it, it cannot start. */
const lacking = (w: Web) =>
  stepsOf(w).filter((s) => s.state === 'todo' && ['machine', 'model', 'feishu'].includes(s.id));

const doneButton = (kind = 'quiet') => press('finish', tr`Go to the admin console`, { kind });

/**
 * Without a service, or if an earlier version was installed halfway: they start it themselves, and it goes on by itself
 * once it runs.
 */
function runPage(w: Web): Html {
  if (settingsOf(w)?.channel !== 'feishu') {
    return html`${head(tr`Use it in the terminal`, tr`Feishu is not connected yet; you can try it out in the terminal first.`)}${sheet(html`<p>${tr`Open another terminal and run:`}</p>${copy(startCommand(w))}<p class="soft small">${tr`Type something and press Enter to submit a task; press Ctrl-D to exit.`}</p>`)}<div class="end onward">${doneButton('')}</div>`;
  }
  return html`${head(tr`Start the service`, tr`Once it runs, the group is created automatically and this page continues.`)}
${sheet(html`<p>${tr`Run this in another terminal; closing that terminal stops the service:`}</p>${copy(startCommand(w))}`, more(tr`Install it as a system service`, html`<p>${tr`It starts with the machine, and you can close this page and the terminal.`}</p>${form('start', tr`Starting now`, html`<div class="end">${button(tr`Install and start`)}</div>`)}`), poll('alive', html``))}`;
}

const NAMES = {
  harness: [tr`Create the Harness repository`, tr`Kept on this machine, for team rules and notes`],
  service: [tr`Start the service and connect to Feishu`, tr`The first start may take a few minutes`],
  group: [tr`Create the group "${GROUP_NAME}"`, tr`You are added automatically`],
} as const;

/** If the group cannot be created, a private chat works just as well. */
const instead = () => html`<p>${tr`You can also skip the group and send the bot a private message in Feishu.`}</p>
<div class="end">${press('setup-retry', tr`Retry`, { busy: tr`Retrying` })}${press('setup-private', tr`Use a private chat instead`, { kind: 'quiet' })}</div>`;

/**
 * How far each of the automatic items is; reloads the whole page when all are done or the service has to be started by
 * them.
 */
export const settingUp: Part = (w) => {
  if (finished(w) || !stageOf(w) || byHand(w)) return { go: 'guide/start' };
  carryOn(w);
  const at = stageOf(w);
  const { failed } = w.setup ?? {};
  const list = (Object.keys(NAMES) as (keyof typeof NAMES)[]).map((id) => {
    const [title, note] = NAMES[id];
    if (DONE[id](w)) return row({ lamp: 'ok', title });
    if (failed?.at === id) return row({ lamp: 'bad', title, note: failed.why });
    return row({ lamp: 'wait', title, note: id === at ? note : '' });
  });
  const again = html`<div class="end">${press('setup-retry', tr`Retry`, { busy: tr`Retrying` })}</div>`;
  return html`${rows(list)}${failed ? (failed.at === 'group' ? instead() : again) : waiting(tr`In progress; this page continues by itself when it is done`)}`;
};

/** They started it in a terminal, so it goes on. */
export const alive: Part = (w) => (serviceOf(w).state === 'off' ? html`` : { go: 'guide/start' });

function askPage(w: Web): Html {
  const bot = marks(w).get('bot') || tr`Bot`;
  const group = firstGroup(w);
  const chat = group && group !== '-' ? group : undefined;
  const say = copy(tr`Tell us what you can do for our team`);
  const steps = chat
    ? html`<li><b>${trHtml`Open the group "${GROUP_NAME}"`}</b><p class="soft">${tr`The group was created and enabled, and you are in it.`}</p><div class="end">${enter(w, chat, tr`Open the group`, '')}</div></li>
<li><b>${tr`Send the first message`}</b><p class="soft">${trHtml`Type <b>@${bot}</b>, choose it from the list, then send:`}</p>${say}</li>`
    : html`<li><b>${trHtml`Send ${bot} a private message in Feishu`}</b><p class="soft">${tr`Search for the name of the bot in Feishu, open the chat and send:`}</p>${say}</li>`;
  const notes = w.setup?.notes;
  return html`${head(tr`Send the first message in Feishu`, tr`The bot is ready; the installation is complete once you receive an answer.`)}${notes && alert('warn', notes.join(' '))}
${sheet(html`<ol class="steps">${steps}<li>${trHtml`<b>Wait for the answer</b>${poll('first', first(w), 1500)}`}</li></ol>`)}
${sheet(more(tr`Use another group`, later('start-groups', tr`Reading the groups the bot is in`)))}
${aside(doneButton('text mini'))}`;
}

const SAY: Partial<Record<PastTurn['status'], (t: PastTurn) => Html>> = {
  held: () =>
    row({
      lamp: 'warn',
      title: tr`The task was received, but the group is not enabled yet`,
      note: tr`Enable the group under "Use another group" and the task continues automatically.`,
    }),
  failed: (t) =>
    row({
      lamp: 'bad',
      title: tr`The task failed`,
      note: t.error ?? tr`See the task records in the admin console for details.`,
    }),
  rejected: (t) => row({ lamp: 'bad', title: tr`The task was not accepted`, note: t.error ?? '' }),
};

/** If it did not work, says why; otherwise undefined. */
export const tell = (t: PastTurn): Html | undefined => SAY[t.status]?.(t);

function first(w: Web): Html {
  const [t] = turnsOf(w, { limit: 1 });
  if (!t) {
    return html`${waiting(tr`Waiting for the first task`)}${more(tr`Nothing happens after sending`, html`<ul class="dots"><li>${trHtml`Make sure you <b>chose the bot from the list</b>; typing the @ name by hand does not work.`}</li><li>${tr`If you sent it in another group, make sure that group is enabled under "Use another group".`}</li><li>${trHtml`Check the permissions and events in the step for <a href="guide/feishu">Feishu</a>.`}</li></ul>`)}`;
  }
  const line = tell(t);
  return line ? rows([line]) : waiting(tr`Received, working on it`);
}
/** The installation is complete: from now on the admin console opens, starting with the tutorial (D-115). */
function complete(w: Web) {
  mark(w, 'finished', String(Date.now()));
  beginTour(w);
}

/** The first answer completes the installation, no further click is needed. */
export const firstAsk: Part = (w) => {
  if (!finished(w) && !turnsOf(w, { status: ['done'], limit: 1 }).length) return first(w);
  complete(w);
  return { go: 'tour', good: tr`The installation is complete, and the bot has answered its first question.` };
};

export const startGroups: Part = async (w) => {
  const groups = await groupsOf(w).catch((e: Error) => e);
  if (groups instanceof Error)
    return html`<p class="bad">${trHtml`Cannot read the list of groups: ${groups.message}`}</p>`;
  const usable = groups.filter((g) => !g.external);
  const make = form(
    'group-new',
    tr`Creating`,
    field('name', tr`Name of the group`, { value: 'Team Harness' }),
    html`<div class="end">${button(tr`Create the group`, usable.length ? 'quiet mini' : '')}</div>`,
  );
  const by = html`<p>${trHtml`Create a group in Feishu and add the bot under <b>Bots</b> in the group settings, then <a href="guide/start">refresh this page</a>.`}</p>`;
  return usable.length
    ? html`${groupRows(w, usable)}${more(tr`Create a new group`, make)}`
    : html`<p class="soft">${groups.length ? tr`The bot is not in any internal group it could use.` : tr`The bot is not in any group yet.`}</p>${make}${more(tr`Create one by hand in Feishu`, by)}`;
};

export const startStep: View = (w): Screen => {
  const lack = lacking(w);
  const at = 'guide/start';
  if (lack.length) {
    const go = (id: string) => html`<a class="btn mini" href="guide/${id}">${tr`Set it up`}</a>`;
    return {
      title: tr`Start using it`,
      at,
      body: html`${head(tr`Some steps are not done yet`, tr`Complete the steps below to start the service.`)}${sheet(rows(lack.map((s) => row({ lamp: 'bad', title: s.name, action: go(s.id) }))))}`,
    };
  }
  const feishu = settingsOf(w)?.channel === 'feishu';
  const left = stageOf(w);
  if (feishu) carryOn(w);
  const doing = () =>
    html`${head(tr`Completing the installation`, tr`Usually takes less than a minute; there is nothing to do.`)}${sheet(poll('setting-up', waiting(tr`In progress; this page continues by itself when it is done`), 1000))}`;
  const body = !feishu || (left && byHand(w)) ? runPage(w) : left ? doing() : askPage(w);
  return { title: tr`Start using it`, at, body };
};

export const startActs: Record<string, Act> = {
  start: (w) => {
    useService(w);
    w.setup = undefined;
    return { go: 'guide/start' };
  },
  'setup-retry': (w) => {
    w.setup = undefined;
    return { go: 'guide/start' };
  },
  'setup-private': (w) => {
    usePrivateChat(w);
    w.setup = undefined;
    return { go: 'guide/start' };
  },
  finish: (w) => {
    complete(w);
    return { go: './' };
  },
};
