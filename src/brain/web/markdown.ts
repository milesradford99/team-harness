// Turns the Markdown an agent wrote into a web page: headings, lists, tables, code, quotes and the common inline
// formats; everything else is shown as it is.
// All text is escaped by the html template, so HTML in the original has no effect; only http and https links are
// recognized.
import { type Html, html, type Part } from './html.ts';
import { out } from './ui.ts';

/** Every part has a limited length: an agent wrote this text, and one strange line must not freeze the page. */
const INLINE =
  /`([^`\n]{1,2000})`|\*\*([^\n]{1,2000}?)\*\*|~~([^\n]{1,2000}?)~~|\[([^\]\n]{1,500})\]\((https?:\/\/[^\s)]{1,2000})\)|(https?:\/\/[^\s<>"'`）)，。；、]+)/g;

export function inline(text: string): Part[] {
  const done: Part[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const [all, code, bold, gone, label, href, url] = m;
    done.push(text.slice(at, m.index));
    if (code) done.push(html`<code>${code}</code>`);
    else if (bold) done.push(html`<b>${inline(bold)}</b>`);
    else if (gone) done.push(html`<s>${inline(gone)}</s>`);
    else if (label && href) done.push(out(href, label));
    else if (url) done.push(out(url, url));
    at = m.index + all.length;
  }
  done.push(text.slice(at));
  return done;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEAD = /^#{1,6}\s+(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll('\\|', '|'));

/** The lines from at on that match, one after the other. */
function run(lines: string[], at: number, fits: (line: string) => boolean): string[] {
  let end = at;
  while (end < lines.length && fits(lines[end] as string)) end++;
  return lines.slice(at, end);
}

const isGrid = (lines: string[], at: number) => {
  const [head = '', divider = ''] = lines.slice(at, at + 2);
  return head.includes('|') && divider.includes('-') && divider.length < 1000 && DIVIDER.test(divider);
};

type Taken = [Html, lines: number];

function fence(lines: string[], at: number): Taken | undefined {
  const mark = FENCE.exec(lines[at] as string)?.[1];
  if (!mark) return undefined;
  const body = run(lines, at + 1, (l) => !l.trim().startsWith(mark));
  return [html`<pre>${body.join('\n')}</pre>`, body.length + 2];
}

function grid(lines: string[], at: number): Taken | undefined {
  if (!isGrid(lines, at)) return undefined;
  const head = lines[at] as string;
  const body = run(lines, at + 2, (l) => l.includes('|'));
  const row = (line: string, cell: (c: Part[]) => Html) => html`<tr>${cells(line).map((c) => cell(inline(c)))}</tr>`;
  const table = html`<div class="wide"><table><thead>${row(head, (c) => html`<th>${c}</th>`)}</thead><tbody>${body.map((l) => row(l, (c) => html`<td>${c}</td>`))}</tbody></table></div>`;
  return [table, body.length + 2];
}

/** A list: whatever is indented more than its first item belongs to the item above. */
function items(lines: string[], at: number): Taken | undefined {
  const first = ITEM.exec(lines[at] as string);
  if (!first) return undefined;
  const indent = first[1]?.length ?? 0;
  const deeper = (l: string) => /^\s*/.exec(l)?.[0].length ?? 0;
  const mine = run(lines, at, (l) => (ITEM.test(l) ? deeper(l) >= indent : !!l.trim() && deeper(l) > indent));
  const groups: string[][] = [];
  for (const l of mine) {
    if (deeper(l) === indent && ITEM.test(l)) groups.push([ITEM.exec(l)?.[3] ?? '']);
    else groups.at(-1)?.push(l.slice(Math.min(deeper(l), indent + 2)));
  }
  const body = groups.map(([head = '', ...rest]) => {
    const inner = rest.length ? markdown(rest.join('\n')) : '';
    return html`<li>${inline(head.replace(/^\[ \] /, '☐ ').replace(/^\[x\] /i, '☑ '))}${inner}</li>`;
  });
  const start = Number.parseInt(first[2] ?? '', 10);
  return [Number.isNaN(start) ? html`<ul>${body}</ul>` : html`<ol start="${start}">${body}</ol>`, mine.length];
}

function quote(lines: string[], at: number): Taken | undefined {
  const mine = run(lines, at, (l) => QUOTE.test(l));
  if (!mine.length) return undefined;
  return [html`<blockquote>${markdown(mine.map((l) => l.replace(QUOTE, '')).join('\n'))}</blockquote>`, mine.length];
}

function heading(lines: string[], at: number): Taken | undefined {
  const line = lines[at] as string;
  if (RULE.test(line)) return [html`<hr>`, 1];
  const m = HEAD.exec(line);
  return m ? [html`<h4>${inline((m[1] ?? '').replace(/\s#+$/, ''))}</h4>`, 1] : undefined;
}

const SHAPES = [fence, heading, grid, quote, items];
/**
 * This line starts something else and does not continue the paragraph before it. Looks only at the line without
 * rendering it: with many levels inside, rendering each level twice would never end.
 */
const starts = (lines: string[], at: number) =>
  [FENCE, HEAD, RULE, QUOTE, ITEM].some((re) => re.test(lines[at] as string)) || isGrid(lines, at);

function paragraph(lines: string[], at: number): Taken {
  let end = at + 1;
  while (end < lines.length && lines[end]?.trim() && !starts(lines, end)) end++;
  const mine = lines.slice(at, end);
  return [html`<p>${mine.map((l, i) => [i > 0 && html`<br>`, inline(l)])}</p>`, mine.length];
}

export function markdown(text: string): Html {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const done: Html[] = [];
  for (let at = 0; at < lines.length; ) {
    if (!lines[at]?.trim()) {
      at++;
      continue;
    }
    const taken = SHAPES.reduce<Taken | undefined>((got, s) => got ?? s(lines, at), undefined) ?? paragraph(lines, at);
    done.push(taken[0]);
    at += taken[1];
  }
  return html`<div class="md">${done}</div>`;
}
