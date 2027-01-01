// The entry of the page: fetches the list regularly, and turns clicks and input into requests.
import type { CardFeedback, InboxItem } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import type { Ask, Detail, List } from '../protocol.ts';
import { call, enroll, SignedOut, signedIn, signOut } from './api.ts';
import { loadRooms, search } from './find.ts';
import { write } from './form.ts';
import { keys } from './keys.ts';
import { $, draw, goBack, grow, hooks, redraw, say, undone } from './screen.ts';
import { canLeave, close, filledOf, find, isMine, isSchedule, items, mine, pick, rows, S } from './state.ts';
import { swipes } from './swipe.ts';
import { zoneNow } from './text.ts';

const [EVERY_MS, HANDLED_MS] = [5000, 10_000];
const swipe = swipes(
  () => !S.wide && !S.open && !S.sheet,
  (id, way) => {
    const i = find(id);
    if (!i) return;
    if (way === 'left' && isMine(i)) S.sheet = { kind: 'later', id };
    else if (way === 'right' && i.kind === 'result') void press(i, 'seen');
    draw();
  },
);
function trouble(e: unknown) {
  if (e instanceof SignedOut) S.signedIn = false;
  S.trouble = (e as Error).message;
}

let busy: Promise<void> | undefined;
/** Fetches the list and the task that is open; only redraws if something changed. */
function refresh(): Promise<void> {
  busy ??= (async () => {
    const before = JSON.stringify([S.list, S.detail, S.trouble, S.signedIn, zoneNow()]);
    const id = S.open;
    try {
      const [list, detail] = await Promise.all([
        call<List>({ do: 'list' }),
        id ? call<Detail | undefined>({ do: 'open', id }) : undefined,
      ]);
      S.list = list;
      if (id === S.open) S.detail = detail;
      S.trouble = '';
    } catch (e) {
      trouble(e);
    }
    busy = undefined;
    redraw(JSON.stringify([S.list, S.detail, S.trouble, S.signedIn, zoneNow()]) !== before, swipe.busy());
  })();
  return busy;
}
const fresh = async () => {
  await busy;
  await refresh();
};

function open(id: string, from?: string) {
  S.from = from;
  S.open = id;
  S.detail = undefined;
  void fresh();
}
/** Going through them: the next one that still needs handling; back to the list if there is none. */
function step(from: string) {
  const next = S.flow?.slice(S.flow.indexOf(from) + 1).find((id) => items().some((i) => i.id === id && isMine(i)));
  if (next) return open(next);
  const left = mine().length;
  close();
  say(left ? tr`You have seen them all; ${left} left to do.` : tr`All done.`);
}

async function send(ask: Ask): Promise<boolean> {
  try {
    const { ok, text } = await call<CardFeedback>(ask);
    say(text);
    return ok;
  } catch (e) {
    say((e as Error).message);
    if (e instanceof SignedOut) trouble(e);
    return false;
  }
}

/** The neighbor in the list when there are three columns: the one after it, or the one before it if there is none. */
const beside = (id: string) => {
  const all = rows();
  const at = all.findIndex((i) => i.id === id);
  return (all[at + 1] ?? all[at - 1])?.id;
};

/**
 * Where to go after handling one: stays if it still needs them (for example another question follows), otherwise the
 * next one, or back to the list.
 */
async function after(i: InboxItem) {
  const next = beside(i.id);
  if (isMine(i)) S.handled.set(i.id, JSON.stringify(i));
  setTimeout(() => S.handled.delete(i.id), HANDLED_MS);
  S.sheet = undefined;
  await fresh();
  const same = items().find((x) => x.id === i.id);
  const stay = isSchedule(i) ? !!same : !isMine(i) || (same && isMine(same));
  if (S.wide) {
    // Stays if it is still listed in the middle (for example when viewing a group), and only moves on once it is gone.
    if (S.open === i.id && !rows().some((x) => x.id === i.id)) next ? open(next) : close();
  } else if (S.open === i.id && !stay) {
    if (S.flow) step(i.id);
    else close();
  }
  draw();
}

async function press(i: InboxItem, button: string) {
  if (button === 'seen') S.ticked.add(i.id);
  const ok = await send({ do: 'press', id: i.id, button, basis: i.basis, ...filledOf(i) });
  S.ticked.delete(i.id);
  if (!ok) {
    await fresh();
    return draw();
  }
  const back = button === 'seen' ? 'unseen' : button.startsWith('later:') ? 'now' : undefined;
  await after(i);
  if (!back) return;
  say(back === 'now' ? tr`Moved to Later.` : tr`Confirmed.`, () => void restore([i], back));
}

async function restore(all: InboxItem[], button: string) {
  for (const i of all) {
    S.handled.delete(i.id);
    await send({ do: 'press', id: i.id, button, basis: i.basis });
  }
  await fresh();
  draw();
}

async function seenAll() {
  const all = mine().filter((i) => i.kind === 'result');
  const done: InboxItem[] = [];
  for (const i of all) if (await send({ do: 'press', id: i.id, button: 'seen', basis: i.basis })) done.push(i);
  await fresh();
  draw();
  say(tr`Confirmed ${done.length}.`, () => void restore(done, 'unseen'));
}

/** If the button says it needs another confirmation, asks first. */
function tap(id: string, button: string, sure: boolean) {
  const i = find(id);
  if (!i) return say(tr`This task has changed`);
  const b = i.buttons.find((x) => x.value === button);
  if (b?.confirm && !sure) S.sheet = { kind: 'confirm', id, button, label: b.label, text: b.confirm };
  else void press(i, button);
}

/** Chooses another item on the left when there are three columns. */
function look(to: Partial<Pick<typeof S, 'nav' | 'place'>>) {
  Object.assign(S, to, { query: '' });
  close();
  $('#main')?.replaceChildren();
}

/** What each button with data-… does. */
const TAPS: Record<string, (value: string, d: DOMStringMap) => void> = {
  open: (id) => open(id),
  run: (id) => open(id, S.open),
  back: goBack,
  close: () => {
    S.sheet = undefined;
  },
  press: (button, d) => tap(d.id ?? '', button, 'sure' in d),
  choose: (value, d) => {
    const i = find(d.id ?? '');
    if (i) pick(i, d.field ?? '', value, 'many' in d);
  },
  tab: (tab) => {
    S.tab = tab as typeof S.tab;
    $('#main')?.replaceChildren();
  },
  fold: (key) => void (S.folded.delete(key) || S.folded.add(key)),
  filter: (key) => {
    S.filter = key as typeof S.filter;
  },
  by: (by) => {
    S.by = by as typeof S.by;
    S.sheet = undefined;
  },
  clear: () => {
    S.query = '';
    S.filter = 'all';
  },
  flow: () => {
    S.flow = mine().map((i) => i.id);
    open(S.flow[0] as string);
  },
  skip: () => step(S.open as string),
  seenAll: () => void seenAll(),
  more: (id) => {
    S.sheet = { kind: 'more', id };
  },
  later: (id) => {
    S.sheet = { kind: 'later', id };
  },
  sheet: (kind) => {
    S.sheet = { kind: kind as 'by' | 'new' | 'account' | 'keys' };
    if (kind === 'new') void loadRooms();
  },
  room: (id) => {
    S.room = id;
  },
  nav: (nav) => look({ nav: nav as typeof S.nav, place: '' }),
  place: (place) => look({ place }),
  undo: () => {
    undone();
  },
  signOut: () =>
    void signOut()
      .then(() => {
        S.sheet = undefined;
        S.signedIn = false;
        draw();
      })
      .catch((e: Error) => say(e.message)),
  reload: () => location.reload(),
};

document.addEventListener('click', (e) => {
  if (swipe.ate()) return e.preventDefault();
  const at = (e.target as Element).closest<HTMLElement>('button, .shade');
  // A click inside something on top does not count as a click on what is behind it.
  if (!at || (at.matches('.shade') && e.target !== at)) return;
  const key = Object.keys(TAPS).find((k) => k in at.dataset);
  if (!key) return;
  TAPS[key]?.(at.dataset[key] ?? '', at.dataset);
  if (key === 'reload') return;
  draw();
});

document.addEventListener('input', (e) => {
  const at = e.target as HTMLInputElement | HTMLTextAreaElement;
  if (at.id === 'q') {
    return search(at.value);
  }
  if (at.dataset.own) return write(at as HTMLTextAreaElement, at.dataset.own);
  const form = at.closest('form');
  S.drafts.set(form?.dataset.say ?? 'new', at.value);
  if (at instanceof HTMLTextAreaElement) grow(at);
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const id = form.dataset.say;
  const text = (S.drafts.get(id ?? 'new') ?? '').trim();
  const go = form.querySelector('button') as HTMLButtonElement;
  const i = find(id);
  if (!text || go.disabled || (id && !i)) return;
  go.disabled = true;
  (document.activeElement as HTMLElement | null)?.blur();
  const ok = await send(id ? { do: 'say', id, text } : { do: 'new', text, room: S.room });
  go.disabled = false;
  if (!ok) return;
  S.drafts.delete(id ?? 'new');
  if (i) return after(i);
  S.sheet = undefined;
  await fresh();
  draw();
});
hooks.load = () => void fresh();
hooks.shown = keys({
  move: (by) => {
    const all = rows();
    const at = all.findIndex((i) => i.id === S.open);
    const next = all[at < 0 ? 0 : at + by];
    if (!next) return;
    open(next.id);
    draw();
    $('.row[aria-current]')?.scrollIntoView({ block: 'nearest' });
  },
  leave: () => {
    if (!canLeave()) return;
    if (S.sheet) S.sheet = undefined;
    else goBack();
    draw();
  },
});
const wide = matchMedia('(min-width: 700px)');
S.wide = wide.matches;
wide.addEventListener('change', () => {
  S.wide = wide.matches;
  // When the window gets narrow, goes back to the list first instead of suddenly showing only the open task.
  if (!S.wide) close();
  draw();
});

const words = await enroll();
S.signedIn = signedIn();
if (!S.signedIn) S.trouble = words ?? '';
draw();
if (words && S.signedIn) say(words);
if (S.signedIn) {
  await refresh();
  setInterval(() => document.visibilityState === 'visible' && S.signedIn && void refresh(), EVERY_MS);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void refresh());
}
