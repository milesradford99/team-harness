// One bar per day in a single color, with the number on the highest one and on the others when pointed at; the same
// numbers are in the table next to it.

import { tr } from '../../../lang/index.ts';
import { type Html, html, trHtml } from '../html.ts';
import { empty } from './parts.ts';

export interface Bar {
  day: string;
  n: number;
  /** What is shown when pointed at. */
  tip: string;
}

const W = 720;
const H = 170;
const FLOOR = H - 28;
const ROOF = 24;

export function bars(list: Bar[], what: string): Html {
  const max = Math.max(1, ...list.map((b) => b.n));
  const step = W / list.length;
  const width = Math.max(2, Math.min(28, step - 2));
  const top = list.findLastIndex((b) => b.n === max);
  const every = Math.ceil(list.length / 8);
  const one = (b: Bar, i: number) => {
    const h = b.n ? Math.max(2, ((FLOOR - ROOF) * b.n) / max) : 0;
    const [x, y] = [i * step + (step - width) / 2, FLOOR - h];
    const r = Math.min(4, h, width / 2);
    const last = i === list.length - 1;
    // Text near the edge is aligned inwards so it stays inside.
    const [anchor, at] = x < W * 0.2 ? ['start', x] : x > W * 0.8 ? ['end', x + width] : ['middle', x + width / 2];
    return html`<g tabindex="0" class="${i === top ? 'top' : ''}" aria-label="${tr`${b.day}, ${b.tip}`}"><rect x="${i * step}" y="0" width="${step}" height="${FLOOR}" fill="transparent"/>
<path class="col" d="M${x} ${FLOOR}V${y + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${FLOOR}z"/><text class="tip" x="${at}" y="${Math.max(12, y - 7)}" text-anchor="${anchor}">${trHtml`${b.day.slice(5)} ${b.tip}`}</text>
${(list.length - 1 - i) % every === 0 && html`<text x="${last ? W : i * step + step / 2}" y="${H - 5}" text-anchor="${last ? 'end' : 'middle'}">${b.day.slice(5)}</text>`}</g>`;
  };
  if (!list.some((b) => b.n)) return empty(tr`No ${what} in this period`);
  return html`<svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="${tr`${what} per day`}"><line x1="0" x2="${W}" y1="${FLOOR}" y2="${FLOOR}"/>${list.map(one)}</svg>`;
}
