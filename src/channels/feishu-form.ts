// Draws a form as a Feishu form container, or a single text box, and reads the answers from the callback (Feishu's "Form
// container" and "Input" documentation). The container can only be directly in the body of a card, and everything in it
// needs a name.
import type { Card, CardBox, CardClick, CardField, CardForm } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { buttonOf } from './feishu-buttons.ts';
import type { CardEvent } from './feishu-events.ts';
import { plain, strong, text } from './feishu-text.ts';

/** The title was just above it, with nothing in between. */
const titled = ({ title, chat, task, answer }: Card, f: CardField) => f.label === title && !task && (!!chat || !answer);

/** The most an input takes. Longer answers go into the thread as a message. */
const MAX_TYPED = 1000;
const input = (hint: string) => ({ tag: 'input', width: 'fill', max_length: MAX_TYPED, placeholder: plain(hint) });

/** The text box of a field is an element of its own, so it has its own name. */
const TYPED = '_typed';

function field(card: Card, f: CardField): object[] {
  // An option in a menu is one short line, so what it means goes above the menu.
  const notes = f.options.flatMap((o) => (o.description ? [tr`${o.label}: ${o.description}`] : []));
  const menu = {
    tag: f.many ? 'multi_select_static' : 'select_static',
    name: f.name,
    // Words alone are an answer too, which the client cannot check; the core does.
    required: false,
    width: 'fill',
    placeholder: plain(f.many ? tr`Choose one or more` : tr`Choose one`),
    options: f.options.map((o) => ({ text: plain(o.label), value: o.value })),
  };
  return [
    ...(titled(card, f) ? [] : [strong(f.label)]),
    ...(notes.length ? [text(notes.join('\n'))] : []),
    ...(f.options.length ? [menu] : []),
    { ...input(f.hint), name: `${f.name}${TYPED}`, required: !f.options.length },
  ];
}

/** Longer than the others: what goes here is not an answer of a few words. */
const more = ({ name, label, hint }: CardForm['more']) => [
  strong(label),
  {
    ...input(hint),
    name: `${name}${TYPED}`,
    required: false,
    input_type: 'multiline_text',
    rows: 2,
    auto_resize: true,
  },
];

export const formOf = (card: Card, form: CardForm, callback: object): object => ({
  tag: 'form',
  name: 'form',
  vertical_spacing: '8px',
  elements: [
    ...form.fields.flatMap((f) => field(card, f)),
    ...more(form.more),
    { ...buttonOf({ ...form.submit, does: callback }), name: form.submit.value, form_action_type: 'submit' },
  ],
});

/** Outside a form an input has its own button for sending; the callback says which field it is for. */
export const boxOf = ({ name, hint }: CardBox, value: object): object => ({
  ...input(hint),
  name: `${name}${TYPED}`,
  behaviors: [{ type: 'callback', value: { ...value, th_field: name } }],
});

/** What was chosen and typed. A single choice comes as a string, several as a list, nothing as an empty string. */
export function filledIn({
  form_value,
  input_value,
  value,
}: NonNullable<CardEvent['action']>): Pick<CardClick, 'picked' | 'typed'> {
  if (value?.th_field) return { typed: { [value.th_field]: String(input_value ?? '') } };
  if (!form_value) return {};
  const all = Object.entries(form_value);
  const said = (v: unknown) => typeof v === 'string' && v !== '';
  return {
    picked: Object.fromEntries(
      all.filter(([name]) => !name.endsWith(TYPED)).map(([name, v]) => [name, [v].flat().filter(said) as string[]]),
    ),
    typed: Object.fromEntries(
      all.flatMap(([name, v]) => (name.endsWith(TYPED) && said(v) ? [[name.slice(0, -TYPED.length), String(v)]] : [])),
    ),
  };
}
