// How the card looks when the agent asks a question, and what choosing an option does (D-63). One question at a time;
// once all are answered, the choices form one answer that becomes the next turn's command. All pure functions.
import type { CardButton, Question } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The questions, and the answers chosen so far (in order). */
export interface Asking {
  questions: Question[];
  picked: string[];
}

const TYPE = tr`You can also mention the bot to reply.`;
const MULTI = tr`Mention the bot to reply.`;
/** How to answer in the chat: the task page has its own input box, so it is not mentioned there. */
export const isHowTo = (line: string) => line === TYPE || line === MULTI;
const optionLine = (o: Question['options'][number]) => (o.description ? tr`${o.label}: ${o.description}` : o.label);

/**
 * What to show now: the question is the title and the options are buttons. If several can be chosen, buttons do not
 * work, so all are listed and a typed answer is requested.
 */
export function askingHead({ questions, picked }: Asking): { title: string; lines: string[]; buttons: CardButton[] } {
  const at = picked.length;
  const now = questions[at];
  if (!now) return { title: tr`Answer received`, lines: [], buttons: [] };
  if (questions.some((q) => q.multiSelect)) {
    const lines = questions.flatMap((q) => [
      ...(questions.length > 1 ? [q.question] : []),
      ...q.options.map((o) => `· ${optionLine(o)}`),
      ...(q.multiSelect ? [tr`(choose any number)`] : []),
    ]);
    const title = questions.length > 1 ? tr`${questions.length} questions to confirm` : now.question;
    return { title, lines: [...lines, MULTI], buttons: [] };
  }
  return {
    title: questions.length > 1 ? tr`(${at + 1}/${questions.length}) ${now.question}` : now.question,
    lines: [...now.options.filter((o) => o.description).map(optionLine), TYPE],
    buttons: now.options.map((o, i) => ({ label: o.label, value: `pick:${at}:${i}` })),
  };
}

/** Which option was clicked; undefined if it is not for the question asked now. */
export function pickedOption({ questions, picked }: Asking, button: string): string | undefined {
  const m = /^pick:(\d+):(\d+)$/.exec(button);
  return m && Number(m[1]) === picked.length ? questions[picked.length]?.options[Number(m[2])]?.label : undefined;
}

export const answerPrompt = ({ questions, picked }: Asking): string =>
  [
    'The answer to the question you just asked:',
    ...questions.map((q, i) => `- ${q.question} ${picked[i]}`),
    'Continue with the original task.',
  ].join('\n');
