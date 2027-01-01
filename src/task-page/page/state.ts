// Which page and which task are being looked at, and how the list is grouped.
import type { InboxItem, InboxKind } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import type { Detail, List, Room } from '../protocol.ts';
import type { Icon } from './icons.ts';

export type Sheet =
  { kind: 'later'; id: string } | { kind: 'more'; id: string } | { kind: 'by' | 'new' | 'account' | 'keys' } | Confirm;
interface Confirm {
  kind: 'confirm';
  id: string;
  button: string;
  label: string;
  text: string;
}

interface State {
  signedIn: boolean;
  /** The window is wide enough for three columns (D-98). */
  wide: boolean;
  /** What is selected on the left with three columns: a status or a group. */
  nav: keyof typeof NAV;
  place: string;
  /** What the service found, including tasks older than 7 days; words is what was searched for. */
  found: { words: string; items: InboxItem[] };
  /** The groups a new task can go to and the one chosen; an empty string is the private chat. */
  rooms: Room[];
  room: string;
  list: List | undefined;
  /** Written at the very top when the service cannot be reached; the list is still the previous one. */
  trouble: string;
  tab: 'mine' | 'all' | 'often';
  /** Which task is open. */
  open: string | undefined;
  /** From the runs of which scheduled task it was opened; going back leads there. */
  from: string | undefined;
  detail: Detail | undefined;
  /** The queue when going through them, including those already handled. */
  flow: string[] | undefined;
  filter: keyof typeof FILTERS;
  by: 'state' | 'place';
  query: string;
  folded: Set<string>;
  sheet: Sheet | undefined;
  drafts: Map<string, string>;
  /** What is chosen in the forms but not submitted: by task and result, then the values by field. */
  picked: Map<string, Record<string, string[]>>;
  /** What is typed in them, the same way. */
  typed: Map<string, Record<string, string>>;
  /** Just handled, remembered as they were: not shown until the service has caught up. */
  handled: Map<string, string>;
  /** "Got it" was just clicked, so it is ticked right away. */
  ticked: Set<string>;
}

export const S: State = {
  ...{ wide: false, nav: 'mine', place: '', found: { words: '', items: [] }, rooms: [], room: '' },
  ...{
    signedIn: true,
    list: undefined,
    trouble: '',
    tab: 'mine',
    open: undefined,
    from: undefined,
    detail: undefined,
    flow: undefined,
  },
  ...{ filter: 'all', by: 'state', query: '', folded: new Set(['state:done']), sheet: undefined },
  ...{ drafts: new Map(), picked: new Map(), typed: new Map(), handled: new Map(), ticked: new Set() },
};

/** A new result has new questions, so choices made for the previous one do not carry over. */
const pickKey = (i: InboxItem) => `${i.id}@${i.basis}`;
/** What is chosen and typed so far, as it is submitted; empty if nothing is. */
export function filledOf(i: InboxItem): { picked?: Record<string, string[]>; typed?: Record<string, string> } {
  const [picked, typed] = [S.picked.get(pickKey(i)), S.typed.get(pickKey(i))];
  return { ...(picked ? { picked } : {}), ...(typed ? { typed } : {}) };
}
export const type = (i: InboxItem, name: string, words: string) =>
  S.typed.set(pickKey(i), { ...S.typed.get(pickKey(i)), [name]: words });
export function pick(i: InboxItem, name: string, value: string, many: boolean) {
  const { picked: now = {} } = filledOf(i);
  const had = now[name] ?? [];
  const next = !many ? [value] : had.includes(value) ? had.filter((v) => v !== value) : [...had, value];
  S.picked.set(pickKey(i), { ...now, [name]: next });
}

export function close() {
  S.from = undefined;
  S.open = undefined;
  S.flow = undefined;
  S.detail = undefined;
}

/** Whether Esc has something to close: the right column is always open with three columns, so it does not count. */
export const canLeave = () => !!S.sheet || (!!S.open && !S.wide);

/** Name, icon (spinning if there is none), color. */
export const KINDS: Record<InboxKind, [name: string, sign: Icon | undefined, color: string]> = {
  approve: [tr`Needs your approval`, 'key', 'amber'],
  confirm: [tr`Schedule to confirm`, 'repeat', 'amber'],
  answer: [tr`Needs your answer`, 'ask', 'blue'],
  failed: [tr`Failed, your decision`, 'warn', 'red'],
  halted: [tr`Schedule was paused`, 'warn', 'red'],
  review: [tr`Needs your review`, 'pr', 'violet'],
  result: [tr`Has a result for you`, 'ok', 'green'],
  working: [tr`In progress`, undefined, 'blue'],
  queued: [tr`Waiting in line`, 'clock', 'gray'],
  colleague: [tr`Waiting for someone's approval`, 'user', 'gray'],
  watching: [tr`Waiting for checks or a time`, 'clock', 'gray'],
  later: [tr`Later`, 'clock', 'gray'],
  done: [tr`Done`, 'check', 'gray'],
  scheduled: [tr`Enabled`, 'repeat', 'green'],
  resting: [tr`Paused`, 'stop', 'gray'],
};
/** Those that need a decision get a card each and can be handled right there; the others are listed. */
export const DECIDE: InboxKind[] = ['approve', 'confirm', 'answer', 'failed', 'halted'];
/** What they have to handle themselves, by urgency. */
export const MINE: InboxKind[] = ['approve', 'confirm', 'answer', 'failed', 'halted', 'review', 'result'];
export const REST: InboxKind[] = ['working', 'queued', 'colleague', 'watching', 'later', 'done'];
export const FILTERS = {
  all: { name: tr`All`, kinds: [...MINE, ...REST] },
  working: { name: tr`In progress`, kinds: ['working', 'queued'] },
  waiting: { name: tr`Waiting`, kinds: ['colleague', 'watching'] },
  later: { name: tr`Later`, kinds: ['later'] },
  done: { name: tr`Done`, kinds: ['done'] },
} satisfies Record<string, { name: string; kinds: InboxKind[] }>;

/** The items on the left with three columns. */
export const NAV = {
  mine: { name: tr`To do`, sign: 'tray', kinds: MINE },
  working: { name: tr`In progress`, sign: 'run', kinds: FILTERS.working.kinds },
  waiting: { name: tr`Waiting`, sign: 'user', kinds: FILTERS.waiting.kinds },
  later: { name: tr`Later`, sign: 'clock', kinds: FILTERS.later.kinds },
  done: { name: tr`Done`, sign: 'check', kinds: FILTERS.done.kinds },
  often: { name: tr`Scheduled tasks`, sign: 'repeat', kinds: [] },
} satisfies Record<string, { name: string; sign: Icon; kinds: InboxKind[] }>;

export const isSchedule = (i: InboxItem) => i.id.startsWith('schedule:');
/** Which item on the left it belongs to. Scheduled tasks that need handling are also in "To do". */
export const within = (nav: keyof typeof NAV, i: InboxItem) =>
  nav === 'often' ? isSchedule(i) : (NAV[nav].kinds as InboxKind[]).includes(i.kind);
export const isMine = (i: InboxItem) => MINE.includes(i.kind);
/** Pins are kept per thread, and approval requests have none. */
export const canPin = (i: InboxItem) => i.id.startsWith('reply:');
/** Those where "Got it" can be clicked; those to answer or approve are done once handled. */
export const canSee = (i: InboxItem) => i.kind === 'result' || i.kind === 'failed' || i.kind === 'review';

const settled = (all: InboxItem[]) =>
  all
    .filter((i) => !S.handled.has(i.id) || S.handled.get(i.id) !== JSON.stringify(i))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at - a.at);
export const items = (): InboxItem[] => settled(S.list?.items ?? []);
/** The ones in the list and the ones found. */
export const listed = (id: string | undefined) => [...(S.list?.items ?? []), ...S.found.items].find((i) => i.id === id);
/** Runs older than 7 days are not in the list; one opened from the runs counts too, or its buttons would do nothing. */
export const find = (id: string | undefined): InboxItem | undefined =>
  listed(id) ?? (S.detail && S.detail.id === id ? S.detail : undefined);
/**
 * What matches the search: those in the list with these words show at once, earlier ones and words in answers once the
 * service has found them.
 */
export function searched(): InboxItem[] {
  const words = S.query.trim().toLowerCase();
  const has = (i: InboxItem) => `${i.title} ${i.place} ${i.line}`.toLowerCase().includes(words);
  const found = S.found.words === words ? S.found.items : [];
  const now = new Map((S.list?.items ?? []).map((i) => [i.id, i]));
  const all = new Map([...now.values()].filter(has).map((i) => [i.id, i]));
  for (const i of found) all.set(i.id, now.get(i.id) ?? i);
  return settled([...all.values()]);
}
const ORDER: InboxKind[] = [...MINE, 'scheduled', 'resting', ...REST];
/** What is listed in the middle with three columns, in the order shown. */
export function rows(): InboxItem[] {
  const all = S.query.trim() ? searched() : items().filter((i) => (S.place ? i.place === S.place : within(S.nav, i)));
  return ORDER.flatMap((k) => all.filter((i) => i.kind === k));
}
export const mine = (): InboxItem[] => {
  const all = items();
  return MINE.flatMap((k) => all.filter((i) => i.kind === k));
};
