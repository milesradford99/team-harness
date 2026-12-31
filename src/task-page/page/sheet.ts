// What comes up from the bottom: when to remind again, how to group, more actions, a new task, confirming once more,
// sign-in details.

import { tr } from '../../lang/index.ts';
import { now } from './api.ts';
import { type Icon, icon } from './icons.ts';
import { onKey } from './keys.ts';
import { canPin, find, isMine, S, type Sheet } from './state.ts';
import { clockOf, esc, placeOf } from './text.ts';

const row = (sign: Icon, name: string, data: string, more = '', key = '') => {
  const [at, hint] = onKey(key);
  return `<button class="o" ${data} ${at}><span class="tile gray">${icon(sign)}</span>${esc(name)}<span>${esc(more)}</span>${hint}</button>`;
};

const [EVENING, MORNING, HOUR] = [20, 9, 3600_000];

/** 0 means when there is news. "Tonight" is not offered when the evening has already come. */
export function laterChoices(at: number): [name: string, more: string, until: number][] {
  const today = new Date(at).setHours(EVENING, 0, 0, 0);
  const next = new Date(at);
  next.setDate(next.getDate() + 1);
  const evening: [string, string, number][] = today - at > HOUR ? [[tr`Tonight`, `${EVENING}:00`, today]] : [];
  return [
    [tr`In an hour`, clockOf(new Date(at + HOUR)), at + HOUR],
    ...evening,
    [tr`Tomorrow morning`, `${MORNING}:00`, next.setHours(MORNING, 0, 0, 0)],
    [tr`When there is news`, '', 0],
  ];
}

const later = (id: string) =>
  `<h2>${tr`When should it be back in To do?`}</h2>${laterChoices(now())
    .map(([name, more, until], n) =>
      row('clock', name, `data-press="later:${until}" data-id="${id}"`, more, String(n + 1)),
    )
    .join('')}`;

function more(id: string): string {
  const i = find(id);
  if (!i) return '';
  const open = i.link
    ? `<a class="o" href="${esc(i.link)}" target="_blank" rel="noopener"><span class="tile gray">${icon('link')}</span>${tr`Open in the chat`}</a>`
    : '';
  const pin = canPin(i)
    ? row('pin', i.pinned ? tr`Unpin` : tr`Pin`, `data-press="${i.pinned ? 'unpin' : 'pin'}" data-id="${id}"`)
    : '';
  return `<h2>${esc(i.title)}</h2>${isMine(i) ? row('clock', tr`Handle it later`, `data-later="${id}"`) : ''}${pin}${open}`;
}

/** Where a new task starts. The groups to choose from are added once they arrive. */
export function roomsPart(): string {
  if (!S.rooms.length) return `<p class="soft">${tr`The task starts in your private chat with the bot.`}</p>`;
  const one = (id: string, name: string) =>
    `<button type="button" class="chip" data-room="${esc(id)}" aria-pressed="${S.room === id}">${esc(name)}</button>`;
  const all = [one('', tr`Private chat`), ...S.rooms.map((r) => one(r.id, placeOf(r.name)))].join('');
  const seen = S.room ? tr`Everyone in the group can see this task.` : tr`Only you can see this task.`;
  return `<div class="where" role="group" aria-label="${tr`Where to start it`}">${all}</div><p class="soft">${seen}</p>`;
}

const SHORTCUTS = [
  ['J K', tr`Next, previous`],
  ['1 2 3', tr`Choose an answer by number`],
  ['E', tr`Got it`],
  ['H', tr`Handle it later`],
  ['R', tr`Retry`],
  ['P', tr`Pin`],
  ['Z', tr`Undo`],
  ['C', tr`New task`],
  ['/', tr`Search`],
  ['Esc', tr`Close what is open, leave the input field`],
];
const keysPart = () =>
  `<h2>${tr`Shortcuts`}</h2><dl class="keys">${SHORTCUTS.map(
    ([k = '', what]) =>
      `<dt>${k
        .split(' ')
        .map((x) => `<kbd>${x}</kbd>`)
        .join('')}</dt><dd>${what}</dd>`,
  ).join(
    '',
  )}</dl><p class="soft">${tr`Approving and rejecting have no shortcuts, to avoid pressing them by mistake.`}</p>`;

function inside(s: Sheet): string {
  if (s.kind === 'later') return later(s.id);
  if (s.kind === 'more') return more(s.id);
  if (s.kind === 'confirm')
    return `<h2>${esc(s.text)}</h2><button class="b go wide" data-press="${esc(s.button)}" data-id="${s.id}" data-sure>${esc(s.label)}</button>`;
  if (s.kind === 'by')
    return `<h2>${tr`Group by`}</h2>${row(S.by === 'state' ? 'check' : 'list', tr`By status`, 'data-by="state"')}${row(S.by === 'place' ? 'check' : 'list', tr`By group`, 'data-by="place"')}`;
  if (s.kind === 'account')
    return `<h2>${esc(S.list?.name ?? '')}</h2><p class="soft">${tr`This device is signed in. It is signed out automatically after 30 days without use.`}</p>${row('out', tr`Sign out`, 'data-sign-out')}`;
  if (s.kind === 'keys') return keysPart();
  return `<h2>${tr`New task`}</h2><form data-new><textarea name="text" rows="4" aria-label="${tr`Content of the task`}" placeholder="${tr`What needs to be done?`}">${esc(S.drafts.get('new') ?? '')}</textarea><div id="rooms">${roomsPart()}</div><button class="b go">${tr`Start the task`}</button></form>`;
}

export const sheetPage = () =>
  S.sheet
    ? `<div class="shade" data-close><div class="sheet" role="dialog" aria-modal="true">${inside(S.sheet)}<button class="b wide" data-close>${S.sheet.kind === 'keys' || S.sheet.kind === 'account' ? tr`Close` : tr`Cancel`}</button></div></div>`
    : '';
