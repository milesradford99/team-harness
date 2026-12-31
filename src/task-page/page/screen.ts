// Draws the state on the screen: redraws the whole page without losing the scroll position, and handles the back button
// of phones and the sentence at the bottom.

import { tr } from '../../lang/index.ts';
import { detailPage } from './detail.ts';
import { onKey } from './keys.ts';
import { listPage, signedOutPage } from './list.ts';
import { sheetPage } from './sheet.ts';
import { close, isMine, items, listed, rows, S } from './state.ts';
import { esc } from './text.ts';
import { columnPage, sidePage } from './wide.ts';

const SAY_MS = 6000;
export const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q);

const typing = () => !!document.activeElement?.matches('input, textarea');

function swap(where: string, html: string) {
  const at = $(where);
  if (!at) return;
  const scroller = () => at.querySelector('.scroll, .talk');
  const [top, opened] = [scroller()?.scrollTop ?? 0, [...at.querySelectorAll('details')].map((d) => d.open)];
  // The focus stays on the same button after redrawing, so people using only the keyboard need not start over.
  const focused = at.contains(document.activeElement) ? document.activeElement : undefined;
  const mark = focused?.matches('button') ? JSON.stringify((focused as HTMLElement).dataset) : '';
  at.innerHTML = html;
  if (mark)
    [...at.querySelectorAll('button')].find((b) => JSON.stringify(b.dataset) === mark)?.focus({ preventScroll: true });
  for (const [n, d] of at.querySelectorAll('details').entries()) d.open = opened[n] ?? false;
  const now = scroller();
  if (now) now.scrollTop = top;
}

let [shown, stale] = ['', false];
/**
 * Redraws if something changed. wait: not convenient now, remembers it for the next time. Does not draw while someone
 * is typing either, or the keyboard would close; it catches up afterwards.
 */
export function redraw(changed: boolean, wait: boolean) {
  stale ||= changed;
  if (stale && !wait && !(S.signedIn && typing())) draw();
}
document.addEventListener('focusout', () => setTimeout(() => redraw(false, false)));

/** If it was opened from the runs, goes back to that scheduled task; otherwise back to the list. */
export function goBack() {
  const { from } = S;
  close();
  S.open = from;
  if (from) hooks.load();
}

/** Fetches a task when moving to it; connected in main.ts. */
export const hooks = { load: () => {}, shown: (_id: string) => {} };
/**
 * With three columns there is always one on the right. The selected one stays even if it became another kind, so as not
 * to interrupt someone reading; the first one only takes its place once it is gone.
 */
function choose() {
  if (!S.wide || !S.signedIn || !S.list || S.from || listed(S.open)) return;
  const id = rows()[0]?.id;
  if (id === S.open) return;
  S.open = id;
  S.detail = undefined;
  if (id) queueMicrotask(hooks.load);
}

export function draw() {
  stale = false;
  choose();
  const wide = S.wide && S.signedIn;
  $('#app')?.classList.toggle('wide', wide);
  swap('#side', wide ? sidePage() : '');
  swap('#main', !S.signedIn ? signedOutPage() : wide ? columnPage() : listPage());
  swap('#over', S.signedIn ? detailPage() + sheetPage() : '');
  for (const t of document.querySelectorAll('textarea')) grow(t);
  placeSay();
  const n = S.signedIn ? items().filter(isMine).length : 0;
  document.title = n ? tr`(${n}) My tasks` : tr`My tasks`;
  hooks.shown(S.open ?? '');
  // Just opened: starts from the last answer.
  const now = S.detail?.id === S.open && S.open ? S.open : '';
  if (now && now !== shown && $('.me')) $('#answer')?.scrollIntoView({ block: 'start' });
  shown = now;
  enter();
  keepBack();
}

/**
 * A task opens from the right, and what is on top comes from below. An outer layer moves, so redrawing inside does not
 * interrupt it.
 */
let [paged, sheeted] = ['', false];
function enter() {
  if (S.wide) {
    if (S.sheet && !sheeted) $('.sheet textarea')?.focus();
    [paged, sheeted] = [S.open ?? '', !!S.sheet];
    return;
  }
  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const from = (q: string, transform: string) =>
    !calm &&
    $(q)?.animate([{ transform }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  if (S.open && !paged) from('#over', 'translateX(100%)');
  if (S.sheet && !sheeted) {
    // Sets the focus before moving: while it is off the screen, the browser would push up the whole page to show the
    // focus.
    $('.sheet textarea')?.focus();
    from('.sheet', 'translateY(100%)');
  }
  [paged, sheeted] = [S.open ?? '', !!S.sheet];
}

/**
 * While a task or something on top is open, buttons and input fields are at the bottom, so the sentence goes to the
 * top.
 */
const placeSay = () => $('#say')?.classList.toggle('top', !!(S.open || S.sheet));

export const grow = (t: HTMLTextAreaElement) => {
  t.style.height = 'auto';
  t.style.height = `${t.scrollHeight}px`;
};

/**
 * The back button of phones: closes what is on top first, then the open task, and only leaves the page when there is
 * neither.
 */
let [pushed, own] = [false, false];
function keepBack() {
  const want = !!((S.open && !S.wide) || S.sheet);
  if (want && !pushed) history.pushState(null, '');
  if (!want && pushed) {
    own = true;
    history.back();
  }
  pushed = want;
}
addEventListener('popstate', () => {
  if (own) {
    own = false;
    return;
  }
  pushed = false;
  if (S.sheet) S.sheet = undefined;
  else if (!S.wide) goBack();
  draw();
});

let undo: (() => void) | undefined;
export function undone() {
  ($('#say') as HTMLElement).hidden = true;
  undo?.();
}
let hiding = 0;
export function say(text: string, back?: () => void) {
  const at = $('#say') as HTMLElement;
  clearTimeout(hiding);
  undo = back;
  const [key, hint] = onKey('z');
  at.innerHTML = `<span>${esc(text)}</span>${back ? `<button data-undo ${key}>${tr`Undo${hint}`}</button>` : ''}`;
  placeSay();
  at.hidden = false;
  hiding = setTimeout(() => {
    at.hidden = true;
  }, SAY_MS) as unknown as number;
}
