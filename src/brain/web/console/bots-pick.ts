// The checkboxes in the list of bots (D-116): which ones are selected is in the address, so it survives a refresh,
// going back and adding an account. What can be done with them is in bots-many.ts.
import type { Bot } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { botsOf, botTitle } from '../bots.ts';
import { settingsOf, type Web } from '../context.ts';
import { FIRST } from '../data.ts';
import { type Html, html, trHtml } from '../html.ts';
import { button } from '../ui.ts';

/** What can be changed together. */
export const WHAT = { account: tr`Change account`, model: tr`Change model`, line: tr`Network line` };
export type What = keyof typeof WHAT;
export const whatIn = (set: string | null): What | undefined =>
  Object.hasOwn(WHAT, set ?? '') ? (set as What) : undefined;

export const pickOf = (b: Bot) => b.id ?? FIRST;
export const picksIn = (w: Web, ids: string[]) => botsOf(w).filter((b) => ids.includes(pickOf(b)));

/** The address with these selected and this being changed. */
export function manyAt(bots: Bot[], what: What, to: Record<string, string> = {}): string {
  const q = new URLSearchParams([...bots.map((b) => ['pick', pickOf(b)]), ['set', what], ...Object.entries(to)]);
  return `bots?${q}#many`;
}

/** Takes the selection along when adding an account and comes back with the new one. */
export const forBots = (bots: Bot[]) => bots.map(pickOf).join(',');
export function backWith(w: Web, picked: string, account: string): string | undefined {
  const bots = picksIn(w, picked.split(','));
  return bots.length ? manyAt(bots, 'account', { account }) : undefined;
}

export const pickBox = (w: Web, b: Bot, on: boolean): Html =>
  html`<input type="checkbox" name="pick" value="${pickOf(b)}" form="picked" aria-label="${tr`Select "${botTitle(w, b.id)}"`}"${on && html` checked`}>`;
export const pickAll = () =>
  html`<label class="tick"><input type="checkbox" data-all form="picked" aria-label="${tr`Select all`}"><span class="narrow">${tr`Select all`}</span></label>`;

/** What is in the address besides the selection. */
export function nowOf(q: URLSearchParams): string {
  const now = new URLSearchParams(q);
  now.delete('pick');
  return now.toString();
}

/**
 * A bar over the table header once some are selected, so the table does not move down. now: what is being changed
 * below, which follows the selection.
 */
export const pickBar = (w: Web, now: string): Html =>
  html`<form id="picked" class="picked" action="bots#many" data-now="${now}"><b>${trHtml`Selected: <span data-count></span>`}</b>${(
    Object.entries(WHAT) as [What, string][]
  )
    .filter(([k]) => k !== 'line' || settingsOf(w)?.line)
    .map(([k, label]) =>
      button(label, 'quiet mini', 'set', k),
    )}<a class="btn text mini" href="bots">${tr`Clear the selection`}</a></form>`;
