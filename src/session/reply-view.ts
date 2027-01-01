// What the card of a request looks like now (D-61): the state only records facts; the title, buttons and panels are
// worked out from it. All pure functions.
import type { Card, CardButton, CardPanel, PlanLimit, ThreadRef, TicketNotice } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { changeLink, DONE, firstLine, headline } from './headline.ts';
import { type Asking, askingHead } from './questions.ts';
import { type Head, watchingHead, withFollowing } from './reply-follows.ts';
import { type ShownStep, stepPanel } from './step-view.ts';

/** Something waiting for a person. here: the private message did not arrive, so the buttons are on this card. */
export interface Wait {
  /** The number of the approval request or of the card for enabling. */
  id: string;
  title: string;
  lines: string[];
  /** When the approval request was opened and the title of the private card: needed when it lapses (expiry.ts). */
  at?: number;
  asked?: string;
  here?: { buttons: CardButton[]; panels: CardPanel[] };
}

/** How the last turn ended. */
export type Ending =
  | { how: 'ok' }
  /** spent: because the plan's quota was used up (D-104). */
  | { how: 'failed'; said: string; spent?: PlanLimit | undefined }
  | { how: 'stopped'; by: string };

/**
 * queued: behind an earlier request in the same thread; working: a turn is running; held: cannot start before a person
 * enables the group, confirms the computer or chooses the conversation;
 * refused: not allowed here; ended: the last turn has ended, though it may still wait for approval.
 */
export interface ReplyView {
  phase: 'queued' | 'working' | 'held' | 'refused' | 'ended';
  /** When queued: whose task is running, whether it is their own, and how many are ahead (D-70). */
  behind?: { name: string; own: boolean; ahead: number };
  /** When working: what it is doing. */
  now: string;
  /** The agent's answer. */
  answer: string;
  /** The answer being written, not finished yet. */
  writing: string;
  /** The steps of earlier turns (redone after approval, retried) and of this one. */
  earlier: ShownStep[];
  steps: ShownStep[];
  /** What the service has to say, one line each. */
  facts: string[];
  /**
   * What earlier cards already show (D-70): how many facts and how many characters of the answer. This one only has
   * what came later.
   */
  told?: { facts: number; answer: number };
  /** An addition was handed to the agent and has not been read. */
  unread?: boolean;
  /** When working: it has answered and is only waiting for these background jobs. */
  background?: string[];
  /** What was remembered, and comparisons. */
  folds: CardPanel[];
  waits: Wait[];
  /** Results the task itself is waiting for, after which it continues (D-70). */
  watching?: { id: number; title: string; job?: true }[];
  /** Pull requests it keeps following (D-110). They do not affect whether the request counts as done. */
  following?: { id: number; title: string }[];
  /** Background services that keep running (D-102); these do not affect it either. */
  serving?: { id: number; title: string }[];
  /** Those it stopped following after a long time without changes; they can be followed again. */
  rested?: { id: number; title: string }[];
  /**
   * When model requests were interrupted and it is waiting to retry: the line that goes on the card after retrying
   * (retries.ts).
   */
  broke?: string;
  /** The title when the limit of continuing by itself is reached and the requester has to click "Continue". */
  paused?: string;
  /** The agent asked something and waits for an answer; offers: a message in the main chat passes that on (choices.ts). */
  asking?: Asking | undefined;
  offers?: true | undefined;
  /** The title when approval was not given. */
  denied?: string;
  /** The title when nobody handled the approval request and it lapsed; the requester can click "Retry" to ask again. */
  lapsed?: string;
  ending: Ending;
  /** Which notes were used and who taught them. */
  credit?: string;
  /** How much of the plan's quota was used when the last turn ended (D-104). */
  plan?: string;
  /** How long it ran, not counting time spent waiting for people. */
  workedMs: number;
  /** When the front speaks for a task (D-69): which task it is about, where its thread is, and whom to notify. */
  about?: { task: string; thread: ThreadRef };
  /** The tasks the front started or forwarded to in this turn. */
  topics?: Card['topics'];
  at?: string[];
  /** Not sent yet: the front has nothing to tell people in this turn, or it is not known yet (D-69). */
  quiet?: boolean;
  /** The requester clicked "Got it" (D-96); when it runs again, again remembers that they saw the earlier one. */
  seen?: boolean;
  again?: true;
  /** An answer from the front: it queues for a different reason than tasks. */
  front?: boolean;
}

export const newView = (): ReplyView => ({
  phase: 'working',
  now: tr`Working on it`,
  answer: '',
  writing: '',
  earlier: [],
  steps: [],
  facts: [],
  folds: [],
  waits: [],
  ending: { how: 'ok' },
  workedMs: 0,
});

/** The id of the wait for the requester to choose the conversation (D-130). */
export const COLD = 'cold';
/** Not started, and waits for that choice. */
export const choosing = (v: Pick<ReplyView, 'waits'>) => v.waits.some((w) => w.id === COLD);

export const waitFor = (n: TicketNotice): Wait => ({ id: n.card.id, title: n.title, lines: n.lines });

/** When a button moves to the thread's card, its value carries which card it belongs to. */
const ASK = 'ask|';
export const withButtons = (w: Wait, card: Card): Wait => {
  const move = (b: CardButton) => ({ ...b, value: `${ASK}${card.id}|${b.value}` });
  const panels = card.panels.map((p) => ({ ...p, ...(p.buttons ? { buttons: p.buttons.map(move) } : {}) }));
  return { ...w, here: { buttons: card.buttons.map(move), panels } };
};

/** The reverse of withButtons: which button of which card was really clicked. */
export function askedOf(value: string): { card: string; button: string } | undefined {
  const [head, card, button] = value.split('|');
  return `${head}|` === ASK && card && button ? { card, button } : undefined;
}

/** A new turn starts on the same card: earlier steps stay, an answer from when it failed does not. */
export function begin(v: ReplyView) {
  Object.assign(v, {
    phase: 'working',
    now: v.phase === 'working' ? v.now : newView().now,
    answer: '',
    writing: '',
    earlier: [...v.earlier, ...v.steps.filter((s) => s.state === 'done')],
    steps: [],
  });
  delete v.denied;
  delete v.lapsed;
  delete v.paused;
  delete v.asking;
  if (v.seen) v.again = true;
  delete v.seen;
  delete v.broke;
  delete v.plan;
  delete v.background;
  if (v.told) v.told.answer = 0;
}

export function end(v: ReplyView, ending: Ending, ms: number) {
  v.phase = 'ended';
  v.ending = ending;
  v.writing = '';
  delete v.unread;
  delete v.background;
  v.workedMs += ms;
  const left = ending.how === 'ok' ? 'done' : 'todo';
  v.steps = v.steps.map((s) => (s.state === 'doing' ? { ...s, state: left } : s));
}

const RETRY = (label: string): CardButton => ({ label, value: 'retry', style: 'primary' });

function waiting(waits: Wait[]): Head {
  return {
    tone: 'waiting',
    title: waits[0]?.title ?? '',
    lines: waits.flatMap((w) => w.lines),
    buttons: waits.flatMap((w) => w.here?.buttons ?? []),
  };
}

function ended(v: ReplyView, done: string, titled: boolean): Head {
  const e = v.ending;
  if (e.how === 'stopped')
    return { tone: 'info', title: tr`Stopped`, lines: [tr`Stopped by ${e.by}.`], buttons: [RETRY(tr`Continue`)] };
  if (e.how === 'failed') return { tone: 'failed', title: e.said, lines: [], buttons: [RETRY(tr`Retry`)] };
  if (v.asking) {
    const head = askingHead(v.asking, titled);
    return { tone: 'waiting', ...head, lines: [...head.lines, ...v.waits.flatMap((w) => w.lines)] };
  }
  const watching = v.watching?.length ? watchingHead(v.watching) : undefined;
  if (v.waits.length) {
    const head = waiting(v.waits);
    if (!watching) return head;
    return { ...head, lines: [...head.lines, watching.title], buttons: [...head.buttons, ...watching.buttons] };
  }
  if (v.paused) return { tone: 'waiting', title: v.paused, lines: [], buttons: [RETRY(tr`Continue`)] };
  if (watching) return watching;
  if (v.lapsed) {
    const lines = [tr`If you still need it, click "Retry" to ask again.`];
    return { tone: 'info', title: v.lapsed, lines, buttons: [RETRY(tr`Retry`)] };
  }
  if (v.denied) return { tone: 'info', title: v.denied, lines: [], buttons: [] };
  return { tone: 'done', title: done, lines: [], buttons: [] };
}

/** Why it is queued. Someone else's words are not merged into the running task, so it says why. */
function queuedLines({ behind, front }: ReplyView): string[] {
  // The front handles one message at a time and each is quick; everyone's queue the same way.
  if (front) {
    const who = behind ? tr`${behind.name}'s message is being handled. ` : '';
    return [
      tr`${who}${behind && behind.ahead > 1 ? tr`${behind.ahead} are ahead of it. ` : ''}This one is handled automatically afterwards.`,
    ];
  }
  if (!behind) return [tr`Starts automatically when the previous task is done.`];
  const { name, own, ahead } = behind;
  if (own)
    return [
      ahead > 1
        ? tr`${ahead} tasks are ahead; it starts automatically after them.`
        : tr`Starts automatically when the previous task is done.`,
    ];
  return [
    tr`${name}'s task is running. ${ahead > 1 ? tr`${ahead} tasks are ahead in total. ` : ''}This message is handled automatically afterwards.`,
    tr`Every task only uses its own requester's access, so your message is not merged into ${name}'s task.`,
  ];
}

/**
 * Running. If it has answered and is only waiting for background jobs, it does not say it is still working: the answer
 * can already be read.
 */
function doing({ now, waits, unread, background }: ReplyView): Head {
  const lines = [
    ...waits.flatMap((w) => w.lines),
    ...(unread ? [tr`Addition received; it is handled when the current step is done.`] : []),
  ];
  if (!background?.length) return { tone: 'working', title: now, lines, buttons: [{ label: tr`Stop`, value: 'stop' }] };
  const what = tr`Still running: ${background.join(tr`, `)}. There may be updates when it is done.`;
  const title = tr`Answered; ${background.length} background ${plural(background.length, 'task is', 'tasks are')} still running`;
  return { tone: 'waiting', title, lines: [...lines, what], buttons: [{ label: tr`Stop waiting`, value: 'stop' }] };
}

function headOf(v: ReplyView, done: string, titled: boolean): Head {
  switch (v.phase) {
    case 'queued':
      return {
        tone: 'info',
        title: tr`Queued`,
        lines: queuedLines(v),
        buttons: [{ label: tr`Cancel`, value: 'stop' }],
      };
    case 'working':
      return doing(v);
    case 'refused':
      return { tone: 'info', title: tr`Not available`, lines: [], buttons: [] };
    case 'held':
      return waiting(v.waits);
    case 'ended':
      return withFollowing(v, ended(v, done, titled));
  }
}

const replyCard = (id: number) => `reply:${id}`;
export const replyOf = (card: string) => Number(/^reply:(\d+)$/.exec(card)?.[1] ?? 0) || undefined;

/** The small print at the end. The quota is only written once it has stopped. */
function noteOf(v: ReplyView, { tone }: Head): Pick<Card, 'note'> {
  if (tone === 'working') return {};
  const note = [v.credit, v.phase === 'ended' && v.plan].filter(Boolean).join('\n');
  return note ? { note } : {};
}

/**
 * chat: like speaking in a normal chat, without a title bar and with the answer in full (D-69).
 * whole: including what is on earlier cards, for the web page; in the thread only what came later is written (D-70).
 */
export function render(id: number, v: ReplyView, chat = false, whole = false): Card {
  const told = (!whole && v.told) || { facts: 0, answer: 0 };
  const said = v.answer.slice(told.answer).trim();
  const { title, rest } = headline(said);
  const head = headOf(v, chat ? (firstLine(said) ?? DONE) : title, !chat && !!said);
  // If the title is something else, the answer stays as it is.
  const answer = head.tone === 'done' && !chat ? rest : v.phase === 'working' && v.writing ? v.writing : said;
  const link = head.tone === 'working' ? undefined : changeLink(v.answer);
  const here = v.phase === 'working' ? [] : v.waits.flatMap((w) => w.here?.panels ?? []);
  return {
    id: replyCard(id),
    live: true,
    ...(chat ? { chat } : {}),
    ...(v.at?.length ? { at: v.at } : {}),
    ...(v.about ? { task: v.about.task, about: v.about.thread } : {}),
    ...(v.topics ? { topics: v.topics.filter((t) => t.thread.thread !== v.about?.thread.thread) } : {}),
    ...head,
    ...(answer ? { answer } : {}),
    lines: [...v.facts.slice(told.facts), ...head.lines],
    panels: [...here, ...stepPanel(v, whole), ...v.folds],
    ...(link ? { link } : {}),
    ...noteOf(v, head),
  };
}

/**
 * The message that notifies the requester when it is done. Returns undefined if no notice is needed (still running,
 * waiting for someone, or they stopped it themselves).
 */
export function reminder(v: ReplyView): string | undefined {
  if (
    v.phase !== 'ended' ||
    v.ending.how === 'stopped' ||
    v.quiet ||
    (v.ending.how === 'ok' && (v.waits.length || v.watching?.length) && !v.asking)
  )
    return undefined;
  const { title } = render(0, v);
  return title === DONE ? (firstLine(v.answer) ?? tr`Done`) : title;
}
