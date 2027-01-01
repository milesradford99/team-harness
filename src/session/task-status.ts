// How far a task started by the front is (D-69): what its line in the main chat says, what the front's list says, and
// what the service says when the front cannot speak. All pure functions.
import type { Card, Question } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { TaskLine } from './front-prompt.ts';
import { choosable } from './questions.ts';
import { choosing, type ReplyView, render } from './reply-view.ts';

/** How many days finished tasks stay in the list. */
export const LISTED_MS = 3 * 24 * 3600_000;
/**
 * After how long a stopped one counts as cold: Claude's subscription keeps the prompt cache for 1 hour, and continuing
 * after that has to write the whole conversation again (D-121).
 */
export const COLD_MS = 3600_000;
/**
 * How many steps the list shows and how many characters of the conclusion; one in a notice is to be passed on to
 * people, so it has more.
 */
const MAX_STEPS = 6;
export const MAX_SAID = 600;
export const MAX_NEWS = 8000;

type State = Pick<Card, 'tone'> & { word: string };

/** The status on the line in the main chat: a word, not the current step, so it need not be updated all the time. */
export function stateOf(v: ReplyView): State {
  if (v.phase === 'queued') return { word: tr`Queued`, tone: 'working' };
  if (v.phase === 'working') return { word: tr`In progress`, tone: 'working' };
  // Waiting for the group to be enabled, or for them to confirm the use of their own computer (D-85).
  const own = v.waits.some((w) => w.id.startsWith('use:computer:'));
  if (choosing(v)) return { word: tr`Waiting for an answer`, tone: 'waiting' };
  if (v.phase === 'held')
    return { word: own ? tr`Waiting for confirmation` : tr`Waiting to be enabled`, tone: 'waiting' };
  if (v.phase === 'refused') return { word: tr`Not run`, tone: 'info' };
  if (v.ending.how === 'stopped') return { word: tr`Stopped`, tone: 'info' };
  if (v.ending.how === 'failed') return { word: tr`Not completed`, tone: 'failed' };
  if (v.asking) return { word: tr`Waiting for an answer`, tone: 'waiting' };
  if (v.waits.length) return { word: tr`Waiting for an approval`, tone: 'waiting' };
  if (v.paused) return { word: tr`Waiting for confirmation`, tone: 'waiting' };
  if (v.watching?.length) return { word: tr`Waiting`, tone: 'waiting' };
  if (v.lapsed) return { word: tr`Lapsed`, tone: 'info' };
  return v.denied ? { word: tr`Not approved`, tone: 'info' } : { word: tr`Done`, tone: 'done' };
}

/** How long it has been stopped, such as "5 hours" or "2 days"; not written if it is less than an hour. */
export function idleFor(stoppedAt: number | undefined, now = Date.now()): string | undefined {
  const hours = stoppedAt === undefined ? 0 : Math.floor((now - stoppedAt) / COLD_MS);
  if (hours < 1) return undefined;
  return hours < 48 ? `${hours} ${plural(hours, 'hour')}` : `${Math.floor(hours / 24)} days`;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * An entry in the list: status, steps taken and the latest conclusion, enough for the front to answer "how far is it".
 */
export function lineOf(
  task: Pick<TaskLine, 'id' | 'title' | 'owner' | 'onComputer' | 'bot'>,
  v: ReplyView,
  max = MAX_SAID,
): TaskLine {
  const { word } = stateOf(v);
  const detail = word === tr`Done` || word === tr`Stopped` ? '' : render(0, v).title;
  const steps = [...v.earlier, ...v.steps].filter((s) => s.state !== 'todo').slice(-MAX_STEPS);
  return {
    ...task,
    status: detail ? tr`${word}: ${detail}` : word,
    ...(v.phase === 'working' && steps.length
      ? { steps: steps.map((s) => `${s.text} (${s.state === 'done' ? 'done' : 'in progress'})`) }
      : {}),
    ...(v.phase === 'ended' && v.answer ? { said: clip(v.answer, max) } : {}),
  };
}

/**
 * Besides the status, what the front needs to pass on: who is being waited for, where the approval buttons are, and
 * what the service has to say.
 */
export function detailsOf(v: ReplyView): string[] {
  const waits = v.waits.flatMap((w) => [
    ...w.lines,
    w.here
      ? "The approver could not be reached in private, so the approve button is in the task's thread."
      : 'The approver was asked in private and handles it on the card there.',
  ]);
  const watching =
    v.watching?.map((w) => `Waiting for: ${w.title}. The task continues automatically once there is a result.`) ?? [];
  const following =
    v.following?.map(
      (w) => `Following ${w.title}: the task handles reviews, failed checks and conflicts automatically.`,
    ) ?? [];
  const serving = v.serving?.map((s) => `Running: ${s.title}. To stop or extend it, pass that on to the task.`) ?? [];
  const paused = v.paused
    ? [`${v.paused}. If the requester says to continue, pass it on to the task with send_to_task.`]
    : [];
  const lapsed = v.lapsed
    ? [`${v.lapsed}. If the requester says to request it again, pass it on to the task with send_to_task.`]
    : [];
  return [...v.facts, ...waits, ...watching, ...following, ...serving, ...paused, ...lapsed];
}

/** A task's question as the service asks it directly. Options that can be chosen are already below it. */
export function askPlainly(v: ReplyView, questions: Question[], isPrivate: boolean): string {
  const said = v.answer.trim();
  if (choosable({ questions })) return said || tr`Your decision is needed to continue.`;
  const lines = questions.map((q) => {
    const options = q.options.map((o) => o.label).join(tr`, `);
    return options ? tr`${q.question} (${options})` : q.question;
  });
  const ask = tr`Please confirm: ${lines.join(tr` / `)}\n\n${isPrivate ? tr`Just reply here.` : tr`Mention the bot to reply.`}`;
  return [said, ask].filter(Boolean).join('\n\n');
}

/** A task's result as the service tells it directly: even if the front cannot pass it on, the result has to arrive. */
export function tellPlainly(v: ReplyView): string {
  const { word } = stateOf(v);
  const why = v.ending.how === 'failed' ? tr`It could not be completed: ${v.ending.said}.` : '';
  const waits = v.waits.flatMap((w) => [w.title, ...w.lines]).join('\n');
  const facts = v.phase === 'refused' ? v.facts.join('\n') : '';
  return (
    [why, v.answer.trim(), facts, waits, v.paused, v.lapsed, v.denied].filter(Boolean).join('\n\n') ||
    tr`The task has ended: ${word}.`
  );
}
