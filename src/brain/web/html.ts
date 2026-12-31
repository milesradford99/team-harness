// Small tools for putting HTML together: any text put into a template is escaped, and only what html`…` built is put in
// as it is.
import { locale, textOf, tr } from '../../lang/index.ts';

export class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export type Part = Html | string | number | undefined | false | Part[];

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function put(p: Part): string {
  if (p === undefined || p === false) return '';
  if (Array.isArray(p)) return p.map(put).join('');
  return p instanceof Html ? p.text : String(p).replace(/[&<>"']/g, (c) => ESCAPES[c] as string);
}

export const html = (strings: TemplateStringsArray, ...parts: Part[]) =>
  new Html(strings.reduce((out, s, i) => out + put(parts[i - 1]) + s));

/** Text with markup or parts in it, translated like tr; the holes are escaped as in html. */
export const trHtml = (strings: TemplateStringsArray, ...parts: Part[]) =>
  new Html(textOf(strings).replace(/\{(\d+)\}/g, (_, i) => put(parts[i])));

/**
 * A table; shows empty if there are no rows. A row with a single cell is the title of a group. The headings of number
 * columns start with # and are aligned right; a last column without a heading holds buttons and is aligned right too.
 */
export function table(heads: (string | Html)[], rows: Part[][], empty: Part): Html {
  if (!rows.length) return html`${empty}`;
  const num = heads.map((h) =>
    h instanceof Html ? '' : h.startsWith('#') ? 'num' : h === '' && heads.at(-1) === h ? 'act' : '',
  );
  return html`<div class="wide" tabindex="0"><table><thead><tr>${heads.map((h, i) => html`<th class="${num[i]}">${h instanceof Html ? h : h.replace('#', '')}</th>`)}</tr></thead>
<tbody>${rows.map((r) => (r.length === 1 && heads.length > 1 ? html`<tr class="group"><th colspan="${heads.length}" scope="rowgroup">${r[0]}</th></tr>` : html`<tr>${r.map((c, i) => html`<td class="${num[i]}">${c}</td>`)}</tr>`))}</tbody></table></div>`;
}

const two = (n: number) => String(n).padStart(2, '0');

/** Which day, in the time zone of this machine: 2026-12-22. */
export function day(t: string | number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** To the minute; without the year if it is this year. */
export function when(t: string | number | undefined): string {
  if (!t) return '';
  const d = new Date(t);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const [date, now] = [day(t), day(Date.now())];
  if (date === now) return tr`today ${clock}`;
  return `${date.slice(0, 4) === now.slice(0, 4) ? date.slice(5) : date} ${clock}`;
}

/** The time in lists: the full one is in the tooltip. */
export const stamp = (t: string | number | undefined) =>
  html`<time class="soft keep" title="${t ? `${day(t)} ${new Date(t).toLocaleTimeString(locale, { hour12: false })}` : ''}">${when(t) || '–'}</time>`;
