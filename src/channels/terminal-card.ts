// How the terminal writes a card as lines of text, and how what is typed after /click becomes the fields of its form.
import type { Card, CardButton, CardClick, CardForm, CardTone } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

export const SIGN: Record<CardTone, string> = { working: '⏳', waiting: '⏸', done: '✓', failed: '✗', info: '■' };

/** How to click each button. */
export const hint = (card: Card, b: CardButton) => tr`${b.label}: /click ${card.id} ${b.value}`;

/** Each question with its options, and how to submit them all. */
const formLines = (card: Card, { fields, more, submit }: CardForm): string[] => [
  ...fields.flatMap((f) => [
    `${f.label}${f.many ? tr` (choose any number)` : ''}`,
    ...f.options.map((o) => `  ${f.name}=${o.value} ${o.label}${o.description ? ` · ${o.description}` : ''}`),
  ]),
  `${more.label}: ${more.name}="…"`,
  `${hint(card, submit)} ${fields.map((f) => `${f.name}=… ${f.name}="…"`).join(' ')} ${more.name}="…"`,
];

/** `q0=1 q1=0,2 q1="and this"` as what was chosen and typed in each field. */
export function filledIn(words: string): Pick<CardClick, 'picked' | 'typed'> {
  const all = [...words.matchAll(/(\w+)=(?:"([^"]*)"|(\S*))/g)];
  return {
    picked: Object.fromEntries(all.flatMap(([, name, , v]) => (v === undefined ? [] : [[name, v.split(',')]]))),
    typed: Object.fromEntries(all.flatMap(([, name, v]) => (v === undefined ? [] : [[name, v]]))),
  };
}

/** The content of a card except the title, one item per entry. */
export const contentOf = (card: Card): string[] => [
  ...(card.answer ? [card.answer] : []),
  ...(card.link ? [tr`${card.link.label}: ${card.link.url}`] : []),
  ...card.lines,
  ...card.panels.flatMap((p) => [
    [`▸ ${p.title}`, ...p.lines.map((l) => `  ${l}`)].join('\n'),
    ...(p.buttons ?? []).map((b) => hint(card, b)),
  ]),
  ...(card.form ? formLines(card, card.form) : []),
  ...card.buttons.map((b) => hint(card, b)),
  ...(card.box ? [tr`${card.box.hint}: /click ${card.id} ${card.box.submit} ${card.box.name}="…"`] : []),
  ...(card.asides ?? []),
  ...(card.note ? [card.note] : []),
];
