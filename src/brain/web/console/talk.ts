// One turn on the page of a session, laid out as a conversation: who said what and how the agent answered. The context
// it received, its thinking and its tool calls are folded into "Process", which shows everything when opened
// (record.ts).
// Turns not started by someone speaking (the result of a task, an approval) are a one-line event and do not count as
// the requester's words.
import type { RecordEntry, ToolEntry } from '../../../executor/index.ts';
import { tr } from '../../../lang/index.ts';
import {
  answerTo,
  type PastTask,
  type PastTurn,
  pastTurns,
  SILENT,
  samePlace,
  scheduleTitle,
} from '../../../session/index.ts';
import type { TurnUsage } from '../../usage.ts';
import type { Web } from '../context.ts';
import { keyOf, scheduleOf } from '../data.ts';
import { type Html, html, type Part, stamp, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { markdown } from '../markdown.ts';
import type { Section } from '../sessions.ts';
import { alert, face, poll } from '../ui.ts';
import { lasted, money, type Names, statusChip } from './parts.ts';
import { about, clip, entries, fold } from './record.ts';

export interface Talk {
  w: Web;
  names: Names;
  usage: Map<number, TurnUsage>;
  tasks: PastTask[];
  /** All turns of this session, oldest first. */
  turns: PastTurn[];
  /** Show the whole process. */
  all: boolean;
}

/** Started by someone saying something, and where that came from. Everything else is an event. */
const SPOKEN: Record<string, string> = {
  '': '',
  task: tr`started from the main chat`,
  forward: tr`passed on from the main chat`,
};
export const spoken = (t: PastTurn) => t.origin in SPOKEN;

const EVENTS: Record<string, string> = {
  approval: tr`Approved, continuing`,
  retry: tr`The requester chose to continue`,
  answer: tr`The requester answered the question, continuing`,
  wake: tr`The wait is over, continuing`,
  restart: tr`The service restarted, continuing`,
  proxy: tr`The main chat's agent answered instead, continuing`,
  peer: tr`Received a message from another task, continuing`,
};

/** A sentence someone added on the way (session/running.ts); the service wrote in front of it who said it. */
const ADDED =
  /^(?:\(Team Harness\) (.{1,100}?) added this while the task is running\.|（Team Harness）(.{1,100}?) 在任务进行中补充了一句，)[^\n]*[:：]\s*/;

/** One part: the sentence before it (the first part has none), what the agent did, and what it said at the end. */
interface Stretch {
  heard?: { name: string; text: string; at: string };
  work: RecordEntry[];
  said: string[];
}

/** terminal: done during a takeover in the terminal, where every sentence was typed by someone. */
function stretches(list: RecordEntry[], terminal: boolean): Stretch[] {
  const all: Stretch[] = [{ work: [], said: [] }];
  for (const e of list) {
    const added = e.kind === 'received' ? ADDED.exec(e.text) : null;
    if (e.kind === 'received' && (added || terminal)) {
      const text = added ? e.text.slice(added[0].length) : e.text;
      all.push({ heard: { name: added?.[1] ?? added?.[2] ?? tr`Terminal`, text, at: e.at }, work: [], said: [] });
    } else all.at(-1)?.work.push(e);
  }
  for (const s of all) {
    while (s.work.at(-1)?.kind === 'said') s.said.unshift((s.work.pop() as { text: string }).text);
  }
  return all.filter((s) => s.heard || s.work.length || s.said.length);
}

const person = (name: string, at: Part, text: string, from?: Part) =>
  html`<div class="msg">${face(name, 's')}<div><header><b>${name}</b>${at}${from}</header><blockquote class="bubble">${text || tr`(no text)`}</blockquote></div></div>`;

const agent = (head: Part, body: Part) =>
  html`<div class="msg"><span class="face s">${icon('cpu')}</span><div>${head}${body}</div></div>`;

const linkTo = (session: string | undefined, text: string) =>
  session ? html`<a href="sessions/${session}">${text}</a>` : text;

/** A notice from a task: which task. */
function taskOf({ w, tasks }: Talk, t: PastTurn): PastTask | undefined {
  const [about] = t.originId ? pastTurns(w.state.db, { id: t.originId }) : [];
  return about && tasks.find((k) => k.threadKey === about.threadKey);
}

function opening(k: Talk, t: PastTurn): Html {
  const at = stamp(t.startedAt ?? t.createdAt);
  if (spoken(t)) {
    const main = k.tasks.find((x) => x.threadKey === t.threadKey)?.frontSession;
    const from = SPOKEN[t.origin];
    return person(k.names.of(keyOf(t.commander)), at, t.prompt, from && html`<span>${linkTo(main, from)}</span>`);
  }
  if (t.origin === 'schedule') {
    const s = scheduleOf(k.w, t);
    const name = s && html`<a href="schedules/${s.id}">${trHtml` called "${scheduleTitle(s)}"`}</a>`;
    return html`<p class="event">${icon('clock')}<span>${trHtml`The scheduled task${name} ran automatically`}</span>${at}</p>`;
  }
  const task = taskOf(k, t);
  const name = task && trHtml` named "${linkTo(task.sessionKey, task.title)}"`;
  const text =
    t.origin === 'asked'
      ? trHtml`The task${name} has a question`
      : t.origin === 'ended'
        ? trHtml`The task${name} returned its result`
        : EVENTS[t.origin];
  return html`<p class="event">${icon('history')}<span>${text}</span>${at}</p>`;
}

/** Shows what was done even when folded. */
function work(id: string, list: RecordEntry[], command: string, live: boolean, open: boolean): Part {
  const rows = entries(id, list, command, live).filter(Boolean);
  if (!rows.length) return undefined;
  const tools = list.filter((e) => e.kind === 'tool');
  const did = tools.map((e) => about(e.input) || e.name).join(tr`, `);
  const head = html`<span class="keep">${live ? tr`Working on it` : tr`Process`}</span>${tools.length > 0 && html`<span class="keep">${trHtml`Steps: ${tools.length}`}</span>`}<span class="arg">${did.slice(0, 300)}</span>`;
  return fold(`${id}-w`, 'work', head, html`<div class="flow">${rows}</div>`, open);
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const listOf = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

/** The last step asked the requester something: writes out the question so nothing has to be opened. */
function question(list: RecordEntry[]): string {
  const last = list.findLast((e): e is ToolEntry => e.kind === 'tool');
  if (!last || !['AskUserQuestion', 'ask_user'].includes(last.name)) return '';
  const lines = (q: Record<string, unknown>) => [
    `**${text(q?.question)}**`,
    ...listOf(q?.options).map((o) => `- ${text(o?.label)}${text(o?.description) && tr`: ${text(o.description)}`}`),
  ];
  return listOf(last.input.questions).flatMap(lines).join('\n');
}

/** The tasks started or passed on in this turn, one per row, linked to the task's session. */
function handed({ tasks }: Talk, t: PastTurn | undefined, list: RecordEntry[]): Html | undefined {
  const ids = list.flatMap((e) => {
    if (!t?.front || e.kind !== 'tool' || !e.result || e.result.error) return [];
    if (e.name.endsWith('start_task')) return [Number(/#(\d+)/.exec(e.result.text)?.[1])];
    return e.name.endsWith('send_to_task') ? [Number(e.input.task)] : [];
  });
  const mine = tasks.filter((k) => t && samePlace(k.frontKey, t.threadKey) && ids.includes(k.id));
  if (!mine.length) return undefined;
  return html`<ul class="handed">${mine.map((k) => html`<li><a href="sessions/${k.sessionKey}">${icon('tasks')}<span>${k.title}</span><span class="soft">${k.status}</span>${icon('right')}</a></li>`)}</ul>`;
}

/** The answer kept in the brain: if several turns share one, it is shown on the last. */
const saved = ({ w, turns }: Talk, t: PastTurn) =>
  turns.findLast((x) => x.replyId === t.replyId) === t ? answerTo(w.state.db, t.replyId) : '';

function missing(k: Talk, t: PastTurn): Part {
  if (t.status === 'running') return html`<p class="wait busy">${tr`Starting the agent`}</p>`;
  if (['pending', 'held', 'rejected'].includes(t.status)) return undefined;
  const answer = saved(k, t);
  return html`${answer && markdown(clip(answer))}<p class="soft small">${trHtml`There is no record of how this task was done; only the saved task${answer && tr` and answer`} can be shown.`}</p>`;
}

function answer(k: Talk, t: PastTurn | undefined, s: Stretch, last: boolean): Part {
  const said = s.said.filter((x) => x.trim() !== SILENT).join('\n\n') || question(s.work);
  if (said) return markdown(clip(said));
  if (!last || t?.status !== 'done') return undefined;
  // If the main chat's agent did not pass it on, the service sent it directly (D-69).
  const sent = saved(k, t);
  return sent
    ? html`${markdown(clip(sent))}<p class="soft small">${tr`The agent did not answer; the service sent the content above.`}</p>`
    : html`<p class="soft">${tr`No answer.`}</p>`;
}

function head({ usage }: Talk, t: PastTurn | undefined): Html {
  if (!t) return html`<header><b>${tr`Agent`}</b></header>`;
  const u = usage.get(t.id);
  const facts = [
    t.endedAt && tr`took ${lasted(t)}`,
    u?.models.map((m) => m.model).join(tr`, `),
    u?.cost !== undefined && money(u.cost, u.currency),
  ].filter(Boolean);
  return html`<header>${trHtml`<b>Agent</b>${facts.length > 0 && html`<span>${facts.join(tr`; `)}</span>`}${t.status !== 'done' && statusChip(t.status)}<a class="r" href="turns/${t.id}">Details</a>`}</header>`;
}

/** The agent's side. What someone added on the way goes in between. */
function reply(k: Talk, { turn: t, entries: list }: Section): Html {
  const live = t?.status === 'running';
  const id = t ? `t${t.id}` : `x${Date.parse(list[0]?.at ?? '')}`;
  // In a notice from a task the original words are only one of its sentences, so it is not split there.
  const command = t && spoken(t) ? t.prompt : '';
  const all = stretches(list, !t);
  if (t && !all.length) return agent(head(k, t), missing(k, t));
  const blocks = all.map((s, i) => {
    const last = i === all.length - 1;
    const me = `${id}-${i}`;
    const heard = s.heard && person(s.heard.name, stamp(s.heard.at), s.heard.text);
    if (heard && !s.work.length && !s.said.length && !last) return heard;
    const body = html`${work(me, s.work, i ? '' : command, live && last, k.all || (live && last))}${answer(k, t, s, last)}${handed(k, t, s.work)}${live && last && html`<p class="wait busy">${tr`Working`}</p>`}`;
    return html`${heard}${agent(i === 0 || !t ? head(k, t) : undefined, body)}`;
  });
  return html`${blocks}${t?.error && alert('bad', t.error)}`;
}

export function section(k: Talk, s: Section): Html {
  const { turn: t } = s;
  if (!t)
    return html`<section class="turn"><p class="event">${icon('server')}<span>${tr`Taken over in the terminal`}</span></p>${reply(k, s)}</section>`;
  const body = reply(k, s);
  return html`<section class="turn${!spoken(t) && ' next'}" id="t${t.id}">${opening(k, t)}${t.status === 'running' ? poll(`record?turn=${t.id}`, body, 3000) : body}</section>`;
}

/** The part of a running turn that changes. */
export const live = reply;
