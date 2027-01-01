// Pi has no tool for asking questions, so this adds one that works like Claude Code's AskUserQuestion (D-63, D-69): the
// question goes to the service and the turn ends here.
import type { Question } from '../contracts/index.ts';

export const ASK = 'ask_user';

export const ASK_TOOL = {
  name: ASK,
  description:
    "Asks the requester a question. Use this for what only a person can decide, such as which of two reasonable behaviors the product should have, whether to do something that is hard to undo, or which next step to take once the work is done. Look up first what you can find out yourself. For small details, go with a sensible default and say so in your answer. The round ends as soon as you ask and continues in the same conversation when the answer arrives, so ask all related questions at once, in the requester's language.",
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        description: 'The questions to ask; one is usually enough',
        items: {
          type: 'object',
          properties: {
            question: {
              type: 'string',
              description:
                'A complete sentence. The requester does not see how you worked, so include the background they need',
            },
            options: {
              type: 'array',
              maxItems: 4,
              description:
                '2 to 4 possible answers, shown as buttons. The requester can also type their own. Give an empty array if there are no obvious options',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'The text on the button, a few words' },
                  description: { type: 'string', description: 'What choosing it means' },
                },
                required: ['label'],
              },
            },
            multiSelect: { type: 'boolean', description: 'true if more than one can be chosen' },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
};

export const NO_QUESTION = 'There is no question to show. Check the format of questions.';

type Raw = { question?: unknown; options?: unknown; multiSelect?: unknown };

/** Checks the questions from the model; empty if none can be used. */
export function questionsOf(input: Record<string, unknown>): Question[] {
  const all = Array.isArray(input.questions) ? (input.questions as Raw[]) : [];
  return all.flatMap((q): Question[] => {
    if (typeof q?.question !== 'string' || !q.question.trim()) return [];
    const options = (Array.isArray(q.options) ? (q.options as { label?: unknown; description?: unknown }[]) : [])
      .filter((o) => typeof o?.label === 'string' && o.label)
      .map((o) => ({
        label: String(o.label),
        ...(typeof o.description === 'string' ? { description: o.description } : {}),
      }));
    return [{ question: q.question, options, ...(q.multiSelect === true ? { multiSelect: true } : {}) }];
  });
}
