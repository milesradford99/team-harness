// The two lists: to do, and all tasks.
import type { InboxItem } from '../../contracts/index.ts';
import { plural, tr } from '../../lang/index.ts';
import { now } from './api.ts';
import { icon } from './icons.ts';
import { onKey } from './keys.ts';
import { NO_SCHEDULE, nextOf, schedules } from './schedule.ts';
import { canSee, DECIDE, FILTERS, isMine, items, KINDS, MINE, mine, REST, S, searched } from './state.ts';
import { ago, daysFrom, esc, placeOf, when } from './text.ts';

/** The kind of a task: a colored icon. */
export const signOf = ({ kind }: InboxItem) => {
  const [name, sign] = KINDS[kind];
  return sign ? icon(sign) : `<span class="spin" role="img" aria-label="${name}"></span>`;
};
export const colorOf = ({ kind }: InboxItem) => KINDS[kind][2];
const tile = (i: InboxItem, size = '') => `<span class="tile ${size}">${signOf(i)}</span>`;

export const lineOf = (i: InboxItem) => {
  if (i.kind !== 'later') return i.line;
  return i.until ? tr`back in To do ${when(i.until, now())}` : tr`back in To do when there is news`;
};

/** Approving, declining and stopping have no keys: a wrong key press could not be taken back. */
const KEYS: Record<string, string> = { seen: 'e', retry: 'r' };
/** What is left out on cards that can be handled without opening them. */
const SLOW = new Set(['stop', 'unwait', 'try', 'resume-try', 'delete']);
/** The main one is on the right, where the thumb reaches it most easily. */
export const buttonsOf = (i: InboxItem, quick: boolean): string[] => {
  const own = i.buttons
    .filter((b) => !quick || !SLOW.has(b.value))
    .toSorted((a, b) => Number(a.style === 'primary') - Number(b.style === 'primary'));
  const seen =
    canSee(i) && !(quick && i.kind === 'review')
      ? [{ label: tr`Got it`, value: 'seen', style: i.kind === 'result' ? 'primary' : '' }]
      : [];
  return [...own, ...seen].map(({ label, value, style }) => {
    const kind =
      quick && i.kind !== 'approve' && i.kind !== 'confirm' ? '' : ({ primary: 'go', danger: 'no' }[style ?? ''] ?? '');
    const [key, hint] = onKey(quick ? '' : (KEYS[value] ?? ''));
    return `<button class="b ${kind}" data-press="${esc(value)}" data-id="${i.id}" ${key}>${esc(label)}${hint}</button>`;
  });
};

export const titleOf = (i: InboxItem) => `${i.pinned ? icon('pin', 'pin') : ''}${esc(i.title)}`;
const at = (i: InboxItem) => `<time>${nextOf(i) || ago(i.at, now())}</time>`;
const under = (i: InboxItem) =>
  `<div class="under"><span class="green">${i.kind === 'result' ? `${icon('check')}${tr`Got it`}` : ''}</span><span class="blue">${tr`Later`}${icon('clock')}</span></div>`;

/** A row in the list. Clicking the circle on the right means "Got it". */
function row(i: InboxItem, tagged: boolean): string {
  const ring =
    S.tab === 'mine' && i.kind === 'result'
      ? `<button class="ring ${S.ticked.has(i.id) ? 'on' : ''}" data-press="seen" data-id="${i.id}" aria-label="${tr`Got it`}"><span>${icon('check')}</span></button>`
      : '';
  const tag = i.again ? tr`New result` : tagged ? KINDS[i.kind][0] : '';
  const small = [tag && `<i>${tag}</i>`, i.often && esc(i.often), esc(placeOf(i.place))].filter(Boolean).join(' · ');
  return `<div class="sw ${colorOf(i)}" data-row="${i.id}">${under(i)}<div class="t line"><button class="open" data-open="${i.id}">${tile(i)}<b>${titleOf(i)}</b>${at(i)}<p>${esc(lineOf(i))}</p><small>${small}</small></button>${ring}</div></div>`;
}

/** One that needs a decision: a card that can be handled without opening it. */
const solo = (i: InboxItem) =>
  `<div class="card sw solo ${colorOf(i)}" data-row="${i.id}">${under(i)}<div class="t"><button class="open" data-open="${i.id}">${tile(i, 's')}<span class="kind"><i>${KINDS[i.kind][0]}</i> · ${esc(placeOf(i.place))}</span>${at(i)}<b>${titleOf(i)}</b><p>${esc(lineOf(i))}</p></button><div class="quick">${buttonsOf(i, true).join('')}</div></div></div>`;

function group(key: string, name: string, rows: InboxItem[], tagged = false, more = ''): string {
  if (!rows.length) return '';
  const folded = S.folded.has(key);
  const cards = folded ? '' : `<div class="card">${rows.map((i) => row(i, tagged)).join('')}</div>`;
  return `<div class="g"><button data-fold="${esc(key)}" aria-expanded="${!folded}">${esc(name)}<span>${rows.length}</span>${icon(folded ? 'next' : 'down')}</button>${folded ? '' : more}</div>${cards}`;
}

export const trouble = () => (S.trouble ? `<p class="trouble" role="alert">${esc(S.trouble)}</p>` : '');
/** The service returns at most this many (MAX_FOUND in inbox.ts). */
const FOUND = 50;
const cut = () =>
  S.query.trim() && S.found.items.length >= FOUND && S.found.words === S.query.trim().toLowerCase()
    ? `<p class="soft note">${tr`Only ${FOUND} earlier results are listed. Add more keywords.`}</p>`
    : '';
export const hidden = () =>
  cut() +
  (S.list?.hidden
    ? `<p class="soft note">${tr`${S.list.hidden} more ${plural(S.list.hidden, 'task is', 'tasks are')} not listed: the group is disabled, you are no longer in it, or this cannot be confirmed for now.`}</p>`
    : '');

const face = () =>
  `<button class="i face" data-sheet="account" aria-label="${tr`Sign-in details`}"><span>${esc([...(S.list?.name ?? '')][0]?.toUpperCase() ?? '')}</span></button>`;

export function rest(): string {
  const busy = items().filter((i) => i.kind === 'working' || i.kind === 'queued').length;
  const words = busy
    ? tr`${busy} ${plural(busy, 'task is', 'tasks are')} in progress and will appear here when there is a result.`
    : tr`Tasks appear here when they have a result or need your decision.`;
  return `<span class="tile green">${icon('check')}</span><h2>${tr`You are all caught up`}</h2><p>${words}</p>`;
}
function nothing(): string {
  return `<div class="empty">${rest()}<button class="b" data-tab="all">${tr`View all tasks`}</button></div>`;
}

function minePage(): string {
  const all = mine();
  const of = (k: InboxItem['kind']) => all.filter((i) => i.kind === k);
  const since = all.length ? ago(Math.min(...all.map((i) => i.at)), now()) : '';
  const flow = all.length > 1 ? `<button class="link" data-flow>${tr`One by one`}${icon('next')}</button>` : '';
  const sum = `<div class="sum"><span class="soft">${tr`Listed: ${all.length}`}${since === tr`just now` ? '' : tr` · oldest: ${since}`}</span>${flow}</div>`;
  const every = of('result').length > 1 ? `<button class="link" data-seen-all>${tr`Mark all as seen`}</button>` : '';
  const body = all.length
    ? `${sum}${DECIDE.flatMap(of).map(solo).join('')}${group('mine:review', KINDS.review[0], of('review'))}${group('mine:result', KINDS.result[0], of('result'), false, every)}`
    : nothing();
  return `<div class="top"><h1 class="grow">${tr`To do`}</h1>${face()}</div>${trouble()}<div class="scroll">${body}${hidden()}</div>`;
}

const DAYS = [tr`Today`, tr`Yesterday`, tr`Earlier`];
const dayOf = (i: InboxItem) => DAYS[Math.min(2, -daysFrom(i.at, now()))] ?? DAYS[0];

/** The matching ones of all tasks; only this part is replaced while searching. */
export function results(): string {
  const q = S.query.trim();
  const kinds = FILTERS[S.filter].kinds as string[];
  const rows = (q ? searched() : items()).filter((i) => kinds.includes(i.kind));
  if (!rows.length) {
    const clear = q || S.filter !== 'all' ? `<button class="b" data-clear>${tr`Clear the filters`}</button>` : '';
    return `<div class="empty"><span class="tile gray">${icon('find')}</span><h2>${clear ? tr`No tasks match` : tr`No tasks yet`}</h2>${clear}</div>${hidden()}`;
  }
  const by = `<div class="sum"><span class="soft">${tr`Tasks: ${rows.length}`}</span><button class="link" data-sheet="by">${S.by === 'state' ? tr`By status` : tr`By group`}${icon('down')}</button></div>`;
  const of = (k: string) => rows.filter((i) => i.kind === k);
  if (S.by === 'place') {
    const places = [...new Set(rows.map((i) => i.place))];
    const groups = places.map((p) =>
      group(
        `place:${p}`,
        placeOf(p),
        rows.filter((i) => i.place === p),
        true,
      ),
    );
    return by + groups.join('') + hidden();
  }
  if (S.filter === 'done') {
    return `${by}${DAYS.map((d) =>
      group(
        `day:${d}`,
        d,
        rows.filter((i) => dayOf(i) === d),
      ),
    ).join(
      '',
    )}${hidden()}<p class="soft note">${tr`Tasks of the past 7 days are listed here; search for earlier ones.`}</p>`;
  }
  const own = group('state:mine', tr`To do`, MINE.flatMap(of), true);
  return by + own + REST.map((k) => group(`state:${k}`, KINDS[k][0], of(k))).join('') + hidden();
}

function allPage(): string {
  const count = (kinds: string[]) => items().filter((i) => kinds.includes(i.kind)).length;
  const chips = Object.entries(FILTERS).map(
    ([k, { name, kinds }]) =>
      `<button class="chip" data-filter="${k}" aria-pressed="${S.filter === k}">${name}<span>${count(kinds)}</span></button>`,
  );
  return `<div class="top"><h1 class="grow">${tr`All tasks`}</h1>${face()}</div><label class="find">${icon('find')}<input id="q" type="search" placeholder="${tr`Search all tasks`}" aria-label="${tr`Search all tasks`}" autocomplete="off" value="${esc(S.query)}"></label>${trouble()}<div class="chips">${chips.join('')}</div><div class="scroll" id="results">${results()}</div>`;
}

/** What a kind is called where everything is a scheduled task. */
const OFTEN: Partial<Record<InboxItem['kind'], string>> = {
  confirm: tr`To be confirmed`,
  halted: tr`Paused automatically`,
};

/** "Recurring" on phones: only scheduled tasks for now. */
function oftenPage(): string {
  const all = schedules();
  const kinds = [...new Set([...MINE, 'scheduled' as const, 'resting' as const, ...REST])];
  const groups = kinds.map((k) => {
    const same = all.filter((i) => i.kind === k);
    return group(`often:${k}`, OFTEN[k] ?? KINDS[k][0], same);
  });
  const none = `<div class="empty"><span class="tile green">${icon('repeat')}</span><p>${NO_SCHEDULE}</p></div>`;
  return `<div class="top"><h1 class="grow">${tr`Scheduled tasks`}</h1>${face()}</div>${trouble()}<div class="scroll">${all.length ? groups.join('') : none}${hidden()}</div>`;
}

export function listPage(): string {
  if (!S.list)
    return S.trouble
      ? `<div class="empty"><span class="tile amber">${icon('warn')}</span><h2>${tr`Cannot be loaded for now`}</h2><p>${esc(S.trouble)}</p></div>`
      : `<div class="top"><h1>${tr`To do`}</h1></div><div class="sum soft" role="status">${tr`Loading`}</div>${'<div class="bone"></div>'.repeat(2)}${'<div class="bone s"></div>'.repeat(3)}`;
  const n = items().filter(isMine).length;
  const tab = (key: typeof S.tab, name: string, sign: 'tray' | 'list' | 'repeat', badge = '') =>
    `<button class="tab" data-tab="${key}" ${S.tab === key ? 'aria-current="page"' : ''}>${icon(sign)}${name}${badge}</button>`;
  return `${{ mine: minePage, all: allPage, often: oftenPage }[S.tab]()}<nav><div class="tabs">${tab('mine', tr`To do`, 'tray', n ? `<span class="n">${n}</span>` : '')}${tab('all', tr`All`, 'list')}${tab('often', tr`Scheduled`, 'repeat')}</div><button class="plus" data-sheet="new" aria-label="${tr`New task`}">${icon('plus')}</button></nav>`;
}

/** When not signed in, the whole page only says how to do that. */
export const signedOutPage = () =>
  `<div class="empty"><span class="tile blue">${icon('key')}</span><h2>${tr`Not signed in yet`}</h2><p>${tr`Send <code>/tasks</code> to the bot in a private chat, then click "Open the task page" in the answer.`}</p><p>${tr`The link works only once. After 30 days without using it you have to sign in again.`}</p>${S.trouble ? `<p class="red">${esc(S.trouble)}</p>` : ''}<button class="b go" data-reload>${tr`Retry`}</button></div>`;
