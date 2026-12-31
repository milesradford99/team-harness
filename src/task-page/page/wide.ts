// The left and middle columns in wide windows (D-98); the details on the right are the same as in narrow ones
// (detail.ts).
import type { InboxItem } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { now } from './api.ts';
import { icon } from './icons.ts';
import { onKey } from './keys.ts';
import { colorOf, hidden, lineOf, signOf, titleOf, trouble } from './list.ts';
import { NO_SCHEDULE, nextOf } from './schedule.ts';
import { isMine, items, KINDS, NAV, rows, S, within } from './state.ts';
import { ago, esc, placeOf } from './text.ts';

const on = (yes: boolean) => (yes ? 'aria-current="true"' : '');

export function sidePage(): string {
  const all = items();
  const searching = !!S.query.trim();
  const [fresh, freshHint] = onKey('c');
  const [help, helpHint] = onKey('?');
  const kinds = Object.entries(NAV).map(([k, { name, sign }]) => {
    const n = all.filter((i) => within(k as keyof typeof NAV, i)).length;
    const count = n ? `<i class="${k === 'mine' ? 'n' : ''}">${n}</i>` : '';
    const head = k === 'often' ? `<h3>${tr`Recurring`}</h3>` : '';
    return `${head}<button class="nv" data-nav="${k}" ${on(!searching && !S.place && S.nav === k)}>${icon(sign)}<span>${name}</span>${count}</button>`;
  });
  const places = [...new Set(all.map((i) => i.place))].filter(Boolean).map((p) => {
    const n = all.filter((i) => i.place === p && isMine(i)).length;
    const name = placeOf(p);
    return `<button class="nv" data-place="${esc(p)}" ${on(!searching && S.place === p)} title="${esc(name)}">${icon(name === p ? 'chat' : 'place')}<span>${esc(name)}</span>${n ? `<i>${n}</i>` : ''}</button>`;
  });
  const who = S.list?.name ?? '';
  return `<button class="b go" data-sheet="new" ${fresh}>${icon('plus')}${tr`New task${freshHint}`}</button>
<div class="scroll2" role="navigation" aria-label="${tr`Filter tasks`}">${kinds.join('')}${places.length ? `<h3>${tr`Groups`}</h3>${places.join('')}` : ''}</div>
<button class="nv" data-sheet="keys" ${help}>${icon('keys')}<span>${tr`Shortcuts`}</span>${helpHint}</button>
<button class="nv" data-sheet="account">${icon('user')}<span>${esc(who)}</span></button>`;
}

function row(i: InboxItem): string {
  const tag = i.again ? tr`New result · ` : '';
  return `<button class="row ${colorOf(i)}" data-open="${i.id}" ${on(i.id === S.open)}><span class="tile">${signOf(i)}</span><b>${titleOf(i)}</b><time>${nextOf(i) || ago(i.at, now())}</time><p>${esc(lineOf(i))}</p><small>${tag}${i.often ? `${esc(i.often)} · ` : ''}${esc(placeOf(i.place))}</small></button>`;
}

/** The list in the middle; only this part is replaced while searching. */
export function rowsPart(): string {
  const all = rows();
  const many = !!S.query.trim() || !!S.place || S.nav === 'mine' || S.nav === 'often';
  const groups = [...new Set(all.map((i) => i.kind))].map((k) => {
    const same = all.filter((i) => i.kind === k);
    const every =
      k === 'result' && same.length > 1 && S.nav === 'mine' && !S.place && !S.query.trim()
        ? `<button class="link" data-seen-all>${tr`Mark all as seen`}</button>`
        : '';
    const head = many
      ? `<div class="gh ${KINDS[k][2]}"><b>${KINDS[k][0]}</b><span>${same.length}</span>${every}</div>`
      : '';
    return head + same.map(row).join('');
  });
  const early =
    S.nav === 'done' && !S.place && !S.query.trim()
      ? `<p class="soft note">${tr`Tasks of the past 7 days are listed here; search for earlier ones.`}</p>`
      : '';
  const none = S.query.trim() ? tr`No tasks found` : S.nav === 'often' && !S.place ? NO_SCHEDULE : tr`No tasks here`;
  return `${all.length ? groups.join('') : `<p class="soft note">${none}</p>`}${early}${hidden()}`;
}

export function headPart(): string {
  const name = S.query.trim() ? tr`Search results` : S.place ? placeOf(S.place) : NAV[S.nav].name;
  return `<h1>${esc(name)}</h1><span class="soft">${tr`Listed: ${rows().length}`}</span>`;
}

export function columnPage(): string {
  if (!S.list) return `<div class="ch">${S.trouble ? '' : `<h1>${tr`Loading`}</h1>`}</div>${trouble()}`;
  const [key, hint] = onKey('/');
  return `<div class="ch" id="head">${headPart()}</div><label class="find" ${key}>${icon('find')}<input id="q" type="search" placeholder="${tr`Search all tasks`}" aria-label="${tr`Search all tasks`}" autocomplete="off" value="${esc(S.query)}">${hint}</label>${trouble()}<div class="scroll" id="results">${rowsPart()}</div>`;
}
