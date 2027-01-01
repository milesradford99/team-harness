// The steps of the tutorial (D-115): why each is recommended, what to send and what counts as done. Whether it is done
// is read from the records, nobody has to check boxes.

import { tr } from '../../../lang/index.ts';
import { latestNote } from '../../../memory/index.ts';
import { answerTo, type PastTurn } from '../../../session/index.ts';
import { mark, marks, settingsOf, type Web } from '../context.ts';
import { keyOf, schedulesOf, turnsOf } from '../data.ts';
import { enter } from '../groups-list.ts';
import { extras } from '../guide.ts';
import { type Html, html, trHtml } from '../html.ts';
import { firstGroup } from '../setup-run.ts';
import { copy } from '../ui.ts';

export interface Step {
  id: string;
  name: string;
  /** Why to use it this way, in a sentence or two. */
  why: string;
  done: (w: Web, turns: PastTurn[]) => boolean;
  body: (w: Web) => Html;
  /** It is not waiting for the bot to finish but for something else: says what. */
  waits?: (w: Web, turns: PastTurn[]) => string | undefined;
  /** Something small models mostly do not manage. */
  hard?: boolean;
}

const spoken = (t: PastTurn) => t.origin === '' && t.status === 'done';
/** Something more was said after a task: in its thread, or in the main chat and passed on by the bot. */
const followed = (turns: PastTurn[]) =>
  turns.some(
    (t) =>
      !t.front &&
      t.status === 'done' &&
      ['', 'forward'].includes(t.origin) &&
      turns.some((x) => x.threadKey === t.threadKey && x.id < t.id),
  );
/**
 * Where the tutorial starts: up to which turn, note and scheduled task there were at the time; only what comes later
 * counts. Starting over counts from that moment.
 */
const BEGAN = 'tour-began';
interface Began {
  turn: number;
  note: number;
  schedule: number;
}
const beganAt = (w: Web): Began => JSON.parse(marks(w).get(BEGAN) ?? '{"turn":0,"note":0,"schedule":0}');
const since = (w: Web, turns: PastTurn[]) => turns.filter((t) => t.id > beganAt(w).turn);
/** Addresses of pull requests on the three code platforms. */
const CHANGE = /https?:\/\/\S+\/(pull|pulls|merge_requests)\/\d+/;

/** Open the chat and send a sentence. topic: say it in the thread of a task. */
function say(w: Web, text: string, o: { topic?: boolean; after?: string } = {}): Html {
  const group = firstGroup(w);
  const bot = marks(w).get('bot') || tr`the bot`;
  const chat = group && group !== '-' ? group : undefined;
  const at = trHtml`Type <b>@${bot}</b>, choose it from the list, then send:`;
  const open = o.topic
    ? html`<b>${tr`Open the thread of the previous task`}</b><p class="soft">${tr`Click the reply to the message you just sent. In ordinary groups and private chats, click the name of the task.`}</p>`
    : chat
      ? html`<b>${tr`Open the group`}</b><p class="soft">${tr`You can also do this in another enabled group.`}</p>`
      : html`<b>${trHtml`Send ${bot} a private message in Feishu`}</b>`;
  return html`<ol class="steps"><li>${open}${chat && html`<div class="end">${enter(w, chat, tr`Open the group`)}</div>`}</li>
<li><b>${tr`Send the message`}</b><p class="soft">${chat ? at : tr`Send:`}</p>${copy(text)}${o.after && html`<p class="soft small">${o.after}</p>`}</li></ol>`;
}

const SETTING_UP = tr`Waiting for the setup to be completed; this page updates automatically`;
const noCode = (w: Web) => extras(w).some((x) => x.id === 'code');
const people = (turns: PastTurn[]) => new Set(turns.map((t) => keyOf(t.commander))).size;

export const link = (href: string, text: string) =>
  html`<div class="end"><a class="btn" href="${href}">${text}</a></div>`;

/** In the recommended order. */
export const STEPS: Step[] = [
  {
    id: 'task',
    name: tr`Give the bot a task`,
    why: tr`Anything that needs doing becomes a task. It runs in the background and you get an answer when it is done. Meanwhile you can ask for other things.`,
    done: (w, turns) => {
      return since(w, turns).some((t) => t.status === 'done' && !t.front && ['', 'task'].includes(t.origin));
    },
    body: (w) => say(w, tr`Write a small script that lists the prime numbers below 100, run it and tell me the result`),
  },
  {
    id: 'topic',
    name: tr`Add something in the thread`,
    why: tr`Every task has its own thread, and the agent remembers everything in it. Add to it there and you need not explain the background again.`,
    done: (w, turns) => followed(since(w, turns)),
    body: (w) => say(w, tr`Now add up these prime numbers`, { topic: true }),
  },
  {
    id: 'note',
    name: tr`Have the bot remember an agreement`,
    why: tr`The habits of your team only need to be said once. They are saved as notes that later tasks can use.`,
    hard: true,
    done: (w) => latestNote(w.state.db) > beganAt(w).note,
    waits: (w) => (settingsOf(w)?.harness ? undefined : SETTING_UP),
    body: (w) =>
      settingsOf(w)?.harness
        ? say(w, tr`Remember: we release new versions on Thursdays and never on Fridays`, {
            after: tr`You can also use a real agreement of your team.`,
          })
        : html`<p>${tr`Notes are kept in the Harness repository, which is not set up yet.`}</p>${link('guide/harness', tr`Set it up`)}`,
  },
  {
    id: 'code',
    name: tr`Connect a code repository`,
    why: tr`Once connected, agents can read the code, look into problems and submit PRs.`,
    done: (w) => !noCode(w),
    waits: () => SETTING_UP,
    body: () =>
      html`<p>${tr`For GitHub an App is created with one click; GitLab and Gitee use an access token. Then choose the repositories to connect.`}</p>${link('guide/code', tr`Connect it`)}`,
  },
  {
    id: 'change',
    name: tr`Have the bot submit a PR`,
    why: tr`The agent changes the code and submits a PR, which you review and merge. Start with something small.`,
    hard: true,
    done: (w, turns) =>
      since(w, turns).some((t) => t.status === 'done' && CHANGE.test(answerTo(w.state.db, t.replyId))),
    waits: (w) => (noCode(w) ? SETTING_UP : undefined),
    body: (w) =>
      noCode(w)
        ? html`<p>${tr`Connect a code repository first.`}</p>${link('guide/code', tr`Connect it`)}`
        : say(
            w,
            tr`Find a piece of documentation in our code repository that is out of date or unclear, fix it and submit a PR`,
            {
              after: tr`Without write access it asks for an approval, which an admin can give on the card in the chat or under "Overview".`,
            },
          ),
  },
  {
    id: 'schedule',
    name: tr`Arrange a scheduled task`,
    why: tr`Recurring work can run on a schedule, such as daily summaries, regular checks and reminders.`,
    done: (w) =>
      schedulesOf(w)
        .all()
        .some((s) => s.spec && s.id > beganAt(w).schedule),
    waits: (w) =>
      schedulesOf(w)
        .all()
        .some((s) => s.state === 'draft' && s.id > beganAt(w).schedule)
        ? tr`Waiting to be confirmed. Check the confirmation card in Feishu and click "Confirm"`
        : undefined,
    body: (w) =>
      say(w, tr`Remind everyone every Friday at 4 pm to update their progress of the week`, {
        after: tr`When the confirmation card arrives, check the time and content; it takes effect once you click "Confirm".`,
      }),
  },
  {
    id: 'people',
    name: tr`Invite colleagues`,
    why: tr`The group decides which repositories can be read; write access is set for each member. Members of the same group can see each other's tasks.`,
    done: (_, turns) => people(turns.filter(spoken)) > 1,
    waits: (_, turns) =>
      people(turns) > 1
        ? undefined
        : tr`Waiting for a colleague's first task to finish; this page updates automatically`,
    body: (w) => {
      const group = firstGroup(w);
      const open = group && group !== '-' && html`<div class="end">${enter(w, group, tr`Open the group`)}</div>`;
      return html`<ol class="steps"><li><b>${tr`Add colleagues to the group in Feishu`}</b><p class="soft">${trHtml`You can also add the bot to an existing group of your team and enable it under <a href="groups">Groups</a>.`}</p>${open}</li>
<li><b>${tr`Ask a colleague to send the bot a first message`}</b>${copy(tr`Tell us what you can do for our team`)}</li></ol>`;
    },
  },
];

/** Counts from now on. */
export function beginNow(w: Web) {
  const schedule = Math.max(
    0,
    ...schedulesOf(w)
      .all()
      .map((s) => s.id),
  );
  const began: Began = { turn: turnsOf(w, { limit: 1 })[0]?.id ?? 0, note: latestNote(w.state.db), schedule };
  mark(w, BEGAN, JSON.stringify(began));
}
