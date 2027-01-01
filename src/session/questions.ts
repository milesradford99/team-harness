// How the card looks when the agent asks questions, and what the choices become (D-63, D-132). One question with one
// choice has its options as buttons, everything else is a form answered at once. All pure functions.
import type { Card, CardClick, CardField, Question } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The questions of a turn, waiting to be answered together. */
export interface Asking {
  questions: Question[];
}

const TYPE = tr`You can also mention the bot to reply.`;
const MULTI = tr`Mention the bot to reply.`;
/**
 * Left out on the task page: how to answer in the chat, as it has its own input box, and the question repeated under an
 * answer, as it shows that above the options anyway.
 */
export const isHowTo = (line: string, title?: string) => [TYPE, MULTI, title].includes(line);
const optionLine = (o: Question['options'][number]) => (o.description ? tr`${o.label}: ${o.description}` : o.label);

/** The button that sends a form; only one question at a time waits on a card, so it needs no number. */
const SUBMIT = 'submit';
export const isAnswer = (button: string) => button === SUBMIT || /^pick:\d+:\d+$/.test(button);

const fieldOf = (q: Question, i: number): CardField => ({
  name: `q${i}`,
  label: q.question,
  options: q.options.map((o, n) => ({ ...o, value: String(n) })),
  ...(q.multiSelect ? { many: true } : {}),
});

/** One without options can only be answered in words, so then all are listed and answered that way. */
export const choosable = ({ questions }: Asking): boolean => questions.every((q) => q.options.length);

/** What can be chosen, without a title. */
export function choicesOf({ questions }: Asking): Pick<Card, 'lines' | 'buttons' | 'form'> {
  const [first] = questions;
  if (questions.length === 1 && first && !first.multiSelect)
    return {
      lines: [...first.options.filter((o) => o.description).map(optionLine), TYPE],
      buttons: first.options.map((o, i) => ({ label: o.label, value: `pick:0:${i}` })),
    };
  const submit = { label: tr`Submit`, value: SUBMIT, style: 'primary' as const };
  return { lines: [TYPE], buttons: [], form: { fields: questions.map(fieldOf), submit } };
}

/** titled: the title is at the very top with an answer in between, so a question with buttons is repeated next to them. */
export function askingHead(
  asking: Asking,
  titled: boolean,
): Pick<Card, 'title' | 'lines' | 'buttons'> & Pick<Card, 'form'> {
  const { questions } = asking;
  const [first] = questions;
  const title = questions.length > 1 ? tr`${questions.length} questions to confirm` : (first?.question ?? '');
  if (!choosable(asking)) {
    const lines = questions.flatMap((q) => [
      ...(questions.length > 1 ? [q.question] : []),
      ...q.options.map((o) => `· ${optionLine(o)}`),
      ...(q.multiSelect ? [tr`(choose any number)`] : []),
    ]);
    return { title, lines: [...lines, MULTI], buttons: [] };
  }
  const choices = choicesOf(asking);
  return { title, ...choices, lines: [...(titled && !choices.form ? [title] : []), ...choices.lines] };
}

/**
 * What was chosen for each question, in order; undefined if something is missing or does not exist. Channels check it
 * too, but what they send is not trusted.
 */
export function answersOf(
  { questions }: Asking,
  { button, picked = {} }: Pick<CardClick, 'button' | 'picked'>,
): string[] | undefined {
  const one = questions.length === 1 ? /^pick:0:(\d+)$/.exec(button)?.[1] : undefined;
  const chosen = (i: number) => new Set(one === undefined ? (picked[`q${i}`] ?? []) : [one]);
  const answers = questions.map((q, i) => {
    const values = [...chosen(i)];
    const labels = q.options.filter((_, n) => values.includes(String(n))).map((o) => o.label);
    const fits = labels.length === values.length && (q.multiSelect ? labels.length > 0 : labels.length === 1);
    return fits ? labels.join(tr`, `) : undefined;
  });
  return answers.every((a) => a !== undefined) ? answers : undefined;
}

export const answerPrompt = ({ questions }: Asking, answers: string[]): string =>
  [
    `The answer to the question${questions.length > 1 ? 's' : ''} you just asked:`,
    ...questions.map((q, i) => `- ${q.question} ${answers[i]}`),
    'Continue with the original task.',
  ].join('\n');
