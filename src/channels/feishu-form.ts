// Draws a form as a Feishu form container and reads what was chosen from the callback (Feishu's "Form container"
// documentation). The container can only be directly in the body of a card, and everything in it needs a name.
import type { Card, CardField, CardForm } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

const plain = (content: string) => ({ tag: 'plain_text', content });
const text = (content: string) => ({ tag: 'div', text: plain(content) });
const small = (content: string) => ({
  tag: 'div',
  text: { ...plain(content), text_size: 'notation', text_color: 'grey' },
});

/** The title was just above it, with nothing in between. */
const titled = ({ title, chat, task, answer }: Card, f: CardField) => f.label === title && !task && (!!chat || !answer);

function field(card: Card, f: CardField): object[] {
  // An option in a menu is one short line, so what it means goes above the menu.
  const notes = f.options.flatMap((o) => (o.description ? [tr`${o.label}: ${o.description}`] : []));
  return [
    ...(titled(card, f) ? [] : [text(f.label)]),
    ...(notes.length ? [small(notes.join('\n'))] : []),
    {
      tag: f.many ? 'multi_select_static' : 'select_static',
      name: f.name,
      required: true,
      width: 'fill',
      placeholder: plain(f.many ? tr`Choose one or more` : tr`Choose one`),
      options: f.options.map((o) => ({ text: plain(o.label), value: o.value })),
    },
  ];
}

export const formOf = (card: Card, form: CardForm, callback: object): object => ({
  tag: 'form',
  name: 'form',
  vertical_spacing: '8px',
  elements: [
    ...form.fields.flatMap((f) => field(card, f)),
    {
      tag: 'button',
      name: form.submit.value,
      text: plain(form.submit.label),
      type: 'primary',
      size: 'small',
      form_action_type: 'submit',
      behaviors: [callback],
    },
  ],
});

/** A single choice comes as a string, several as a list. */
export function pickedIn(values: Record<string, unknown> | undefined): { picked?: Record<string, string[]> } {
  if (!values) return {};
  const all = Object.entries(values).map(([name, v]) => [name, [v].flat().filter((x) => typeof x === 'string')]);
  return { picked: Object.fromEntries(all) };
}
