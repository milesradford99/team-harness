// How the card looks when the agent asks questions, and what the answers become (D-63, D-132). One question with one
// choice has its options as buttons, everything else is a form answered at once. Like in the agent's own question tool,
// every question also takes words: another answer, or a note on what is chosen. All pure functions.
import type { Card, CardClick, CardField, CardPanel, Question } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The questions of a turn, waiting to be answered together. */
export interface Asking {
  questions: Question[];
}

/** The answer to one question: the labels of what was chosen, and what was typed. At least one of them is there. */
export interface Answer {
  chosen: string[];
  words: string;
}

const optionLine = (o: Question['options'][number]) => (o.description ? tr`${o.label}: ${o.description}` : o.label);

/** The button that sends a form; only one question at a time waits on a card, so it needs no number. */
const SUBMIT = 'submit';
export const isAnswer = (button: string) => button === SUBMIT || /^pick:\d+:\d+$/.test(button);

/** What is typed below all questions of a form. */
const MORE = 'more';
export const moreOf = ({ typed }: Pick<CardClick, 'typed'>): string => (typed?.[MORE] ?? '').trim();

const nameOf = (i: number) => `q${i}`;
const typeHint = (q: Question) => (q.options.length ? tr`Another answer` : tr`Type your answer`);

const fieldOf = (q: Question, i: number, { length }: Question[]): CardField => ({
  name: nameOf(i),
  // With several questions the labels tell them apart; a single one is already the title.
  label: q.header && length > 1 ? tr`${q.header}: ${q.question}` : q.question,
  options: q.options.map(({ label, description }, n) => ({
    ...{ label, value: String(n) },
    ...(description ? { description } : {}),
  })),
  ...(q.multiSelect ? { many: true } : {}),
  hint: q.options.length ? tr`Another answer, or a note on your choice (optional)` : typeHint(q),
});

/** What the options would look like, for those that come with a drawing. */
const previews = (questions: Question[]): CardPanel[] =>
  questions.flatMap((q) =>
    q.options.flatMap((o) =>
      o.preview ? [{ title: tr`Preview: ${o.label}`, lines: o.preview.split('\n'), code: true as const }] : [],
    ),
  );

/** What can be chosen and typed, without a title. */
export function choicesOf({ questions }: Asking): Pick<Card, 'lines' | 'buttons' | 'form' | 'box' | 'panels'> {
  const [first] = questions;
  const panels = previews(questions);
  if (questions.length === 1 && first && !first.multiSelect)
    return {
      lines: first.options.filter((o) => o.description).map(optionLine),
      buttons: first.options.map((o, i) => ({ label: o.label, value: `pick:0:${i}` })),
      box: { name: nameOf(0), hint: typeHint(first), submit: SUBMIT },
      panels,
    };
  const more = {
    name: MORE,
    label: tr`Anything else`,
    hint: tr`Thoughts or requests besides the questions (optional)`,
  };
  const submit = { label: tr`Submit`, value: SUBMIT, style: 'primary' as const };
  return { lines: [], buttons: [], form: { fields: questions.map(fieldOf), more, submit }, panels };
}

/** titled: the title is at the very top with an answer in between, so a question with buttons is repeated next to them. */
export function askingHead(asking: Asking, titled: boolean): ReturnType<typeof choicesOf> & Pick<Card, 'title'> {
  const { questions } = asking;
  const title = questions.length > 1 ? tr`${questions.length} questions to confirm` : (questions[0]?.question ?? '');
  const choices = choicesOf(asking);
  return { title, ...choices, lines: [...(titled && !choices.form ? [title] : []), ...choices.lines] };
}

/**
 * The answer to each question, in order; undefined if something is missing or does not exist. Channels check it too,
 * but what they send is not trusted.
 */
export function answersOf(
  { questions }: Asking,
  { button, picked = {}, typed = {} }: Pick<CardClick, 'button' | 'picked' | 'typed'>,
): Answer[] | undefined {
  const one = questions.length === 1 ? /^pick:0:(\d+)$/.exec(button)?.[1] : undefined;
  if (one === undefined && button !== SUBMIT) return undefined;
  const answers = questions.flatMap((q, i): Answer[] => {
    const values = [...new Set(one === undefined ? (picked[nameOf(i)] ?? []) : [one])];
    const words = one === undefined ? (typed[nameOf(i)] ?? '').trim() : '';
    const chosen = q.options.filter((_, n) => values.includes(String(n))).map((o) => o.label);
    const fits = chosen.length === values.length && (q.multiSelect || chosen.length <= 1);
    return fits && (chosen.length || words) ? [{ chosen, words }] : [];
  });
  return answers.length === questions.length ? answers : undefined;
}

/** On the card, words are only a reminder of what was said, and four long ones would fill a screen. */
const MAX_WORDS = 100;
const short = (words: string) => (words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS)}…` : words);
/** One answer as the card shows it; words are in quotation marks, so they do not look like an option. */
export function answerLine({ chosen, words }: Answer): string {
  const all = chosen.join(tr`, `);
  if (!words) return all;
  return all ? tr`${all} ("${short(words)}")` : quoted(words);
}
export const quoted = (words: string): string => tr`"${short(words)}"`;

const told = ({ chosen, words }: Answer) =>
  [chosen.join(tr`, `), words && `${chosen.length ? '(they added)' : '(in their own words)'} ${words}`]
    .filter(Boolean)
    .join(' ');

export const answerPrompt = ({ questions }: Asking, answers: Answer[], more = ''): string =>
  [
    `The answer to the question${questions.length > 1 ? 's' : ''} you just asked:`,
    ...questions.map((q, i) => `- ${q.question} ${told(answers[i] as Answer)}`),
    ...(more ? [`Besides the questions, they said: ${more}`] : []),
    'Continue with the original task.',
  ].join('\n');
