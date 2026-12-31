// Using the keyboard in wide windows (D-98). The keys are written on the buttons (data-key), and pressing one clicks
// its button; the hint is drawn next to it, so the two cannot disagree.
import { S } from './state.ts';

/**
 * For this long after moving to another task, number keys do not count: pressing twice must not answer the next task as
 * well.
 */
const SETTLE_MS = 600;

/** The key of a button: what goes into the tag, and the hint that is shown. Neither exists in narrow windows. */
export const onKey = (key: string): [attribute: string, hint: string] =>
  S.wide && key ? [`data-key="${key}"`, `<kbd aria-hidden="true">${key.toUpperCase()}</kbd>`] : ['', ''];

const MOVES: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };

/**
 * In input fields: Enter sends an answer and Shift+Enter starts a new line; a new task takes Ctrl or ⌘ with Enter;
 * Enter in the search goes back to the list.
 */
function typed(e: KeyboardEvent, at: HTMLTextAreaElement | HTMLInputElement) {
  const send = at.matches('.say textarea') ? !e.shiftKey : e.metaKey || e.ctrlKey;
  if (e.key !== 'Enter' || !(send || at.id === 'q')) return;
  e.preventDefault();
  if (at.form) at.form.requestSubmit();
  else at.blur();
}

/** Clicks the button that belongs to the key. While something is open on top, only looks inside that. */
function pressed(e: KeyboardEvent) {
  const button = document.querySelector<HTMLElement>(
    `${S.sheet ? '.sheet' : '#app'} [data-key="${CSS.escape(e.key.toLowerCase())}"]`,
  );
  if (!button) return;
  e.preventDefault();
  button.click();
}

/** The function returned tells it which task it moved to. */
export function keys(o: { move: (by: number) => void; leave: () => void }): (id: string) => void {
  let [shown, since] = ['', 0];
  const early = (key: string) => /^\d$/.test(key) && !S.sheet && Date.now() - since < SETTLE_MS;
  const plain = (e: KeyboardEvent) => {
    const by = S.sheet ? 0 : (MOVES[e.key] ?? 0);
    if (by) e.preventDefault();
    if (by) o.move(by);
    else if (!e.repeat && !early(e.key)) pressed(e);
  };
  document.addEventListener('keydown', (e) => {
    // Choosing characters with an input method.
    if (e.isComposing || e.keyCode === 229) return;
    const at = e.target as HTMLElement;
    const field = at.matches('input, textarea') ? (at as HTMLTextAreaElement) : undefined;
    if (e.key === 'Escape') return field && S.wide && !S.sheet ? field.blur() : o.leave();
    if (!S.wide || !S.signedIn) return;
    if (field) typed(e, field);
    else if (!(e.metaKey || e.ctrlKey || e.altKey)) plain(e);
  });
  return (id) => {
    if (id !== shown) [shown, since] = [id, Date.now()];
  };
}
