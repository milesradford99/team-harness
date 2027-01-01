// The questions of a task answered together: options to choose and a text box for each, and one button to submit them.
import type { CardForm, InboxItem } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { icon } from './icons.ts';
import { lineOf } from './list.ts';
import { grow } from './screen.ts';
import { filledOf, find, S, type as typeIn } from './state.ts';
import { esc } from './text.ts';

/** Every question has a choice or words. */
function isFilled(i: InboxItem, { fields }: CardForm): boolean {
  const { picked = {}, typed = {} } = filledOf(i);
  return fields.every(({ name }) => picked[name]?.length || typed[name]?.trim());
}
/** Several questions, or one where more than one can be chosen: answer first, then submit them all. */
export function formPart(i: InboxItem, form: CardForm): string {
  const { fields, more, submit } = form;
  const { picked = {}, typed = {} } = filledOf(i);
  const title = lineOf(i);
  const box = ({ name, hint }: { name: string; hint: string }) =>
    `<textarea class="own" rows="1" data-own="${esc(name)}" data-id="${i.id}" placeholder="${esc(hint)}" aria-label="${esc(hint)}">${esc(typed[name] ?? '')}</textarea>`;
  const all = fields.map((f) => {
    const rows = f.options.map(({ label, value, description }) => {
      const on = !!picked[f.name]?.includes(value);
      const more = description ? `<small>${esc(description)}</small>` : '';
      const data = `data-choose="${esc(value)}" data-field="${esc(f.name)}" data-id="${i.id}" ${f.many ? 'data-many' : ''}`;
      return `<button class="pick" role="${f.many ? 'checkbox' : 'radio'}" aria-checked="${on}" ${data}><span class="grow"><b>${esc(label)}</b>${more}</span><i>${on ? icon('check') : ''}</i></button>`;
    });
    const name = f.label === title ? '' : `<p>${esc(f.label)}</p>`;
    const many = f.many ? `<small class="soft">${tr`More than one can be chosen`}</small>` : '';
    return `<div class="ask" role="${f.many ? 'group' : 'radiogroup'}" aria-label="${esc(f.label)}">${name}${many}${rows.length ? `<div class="picks">${rows.join('')}</div>` : ''}${box(f)}</div>`;
  });
  return `${all.join('')}<div class="ask"><p>${esc(more.label)}</p>${box(more)}</div><button class="b go" data-press="${esc(submit.value)}" data-id="${i.id}" ${isFilled(i, form) ? '' : 'disabled'}>${esc(submit.label)}</button>`;
}

/** Words for a question. Redrawing would close the keyboard, so only the button next to it changes. */
export function write(at: HTMLTextAreaElement, field: string) {
  grow(at);
  const i = find(at.dataset.id);
  if (!i) return;
  typeIn(i, field, at.value);
  const go = at.closest('.key')?.querySelector<HTMLButtonElement>('.b.go');
  if (go && S.detail?.form) go.disabled = !isFilled(i, S.detail.form);
}
