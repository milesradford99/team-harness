// Turns a group announcement into Markdown. Feishu has two formats: blocks of an upgraded document (docx) and the JSON
// of a legacy one (doc). Headings, lists, quotes, code, tables and links are kept; colors and fonts are not. What has no
// text, such as an image or a spreadsheet, is named, so the agent knows something is there that it cannot see.
import { UNNAMED } from './feishu-names.ts';

/** The name for an open_id; undefined if unknown. */
type NameOf = (openId: string) => string | undefined;
type Json = Record<string, unknown>;

/** One block of an upgraded announcement. Its content is under a key named after its kind, such as `heading1`. */
export interface DocxBlock extends Json {
  block_id: string;
  children?: string[];
}

interface DocxElement {
  text_run?: { content?: string; text_element_style?: { strikethrough?: boolean; link?: { url?: string } } };
  mention_user?: { user_id?: string };
  mention_doc?: { title?: string; url?: string };
  reminder?: { expire_time?: number | string; is_whole_day?: boolean };
  equation?: { content?: string };
}
interface DocxText {
  elements?: DocxElement[];
  style?: { done?: boolean; sequence?: string };
}

const missing = (what: string) => `[${what}: not shown here]`;
const at = (name: string | undefined) => `@${name ?? UNNAMED}`;

/** Links are URL-encoded in both formats. */
function plainUrl(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function styled(text: string, struck: boolean | undefined, url: string | undefined): string {
  // What is crossed out no longer applies, so that must not be lost.
  const shown = struck && text.trim() ? `~~${text}~~` : text;
  const link = url && plainUrl(url);
  return link && link !== text ? `[${shown}](${link})` : shown;
}

function day(ms: number, wholeDay: boolean | undefined): string {
  return Number.isFinite(ms) ? new Date(ms).toLocaleString('sv-SE').slice(0, wholeDay ? 10 : 16) : '';
}

const webPage = ({ component }: { component?: { url?: string } }) =>
  component?.url ? plainUrl(component.url) : missing('web page');

const indent = (lines: string[], by: string) => lines.map((l) => (l ? by + l : l));
const quoted = (lines: string[]) => lines.map((l) => `> ${l}`.trimEnd());
const heading = (level: number, text: string) => `${'#'.repeat(Math.min(level, 6))} ${text}`;
const fenced = (lines: string[]) => ['```', ...lines, '```'];

/** rows: the lines of each cell. */
function table(rows: string[][][]): string[] {
  const cell = (lines: string[]) => lines.filter(Boolean).join('<br>').replaceAll('|', '\\|');
  const all = rows.map((r) => `| ${r.map(cell).join(' | ')} |`);
  return all.length ? [all[0] as string, `|${' --- |'.repeat(rows[0]?.length ?? 0)}`, ...all.slice(1)] : [];
}

/** Blank lines around everything except neighbouring list items, which stay together. */
function join(parts: { lines: string[]; item?: boolean }[]): string[] {
  const out: string[] = [];
  let item = false;
  for (const p of parts) {
    if (!p.lines.some((l) => l.trim())) continue;
    if (out.length && !(item && p.item)) out.push('');
    out.push(...p.lines);
    item = !!p.item;
  }
  return out;
}

const lineOf = (text: DocxText, name: NameOf) =>
  (text.elements ?? [])
    .map((e) => {
      const run = e.text_run;
      if (run) {
        const { strikethrough, link } = run.text_element_style ?? {};
        return styled(run.content ?? '', strikethrough, link?.url);
      }
      if (e.mention_user) return at(name(e.mention_user.user_id ?? ''));
      if (e.mention_doc) return styled(e.mention_doc.title || 'document', false, e.mention_doc.url);
      if (e.reminder) return day(Number(e.reminder.expire_time), e.reminder.is_whole_day);
      return e.equation?.content ?? '';
    })
    .join('');

const META = new Set(['block_id', 'block_type', 'parent_id', 'children', 'comment_ids']);
/** Only hold other blocks; what is in them is shown. */
const HOLDERS = new Set(['page', 'grid', 'grid_column', 'view', 'callout', 'table_cell', 'source_synced', 'undefined']);

class Docx {
  readonly #blocks: Map<string, DocxBlock>;
  readonly #name: NameOf;

  constructor(blocks: DocxBlock[], name: NameOf) {
    this.#blocks = new Map(blocks.map((b) => [b.block_id, b]));
    this.#name = name;
  }

  inside(b: DocxBlock): string[] {
    let n = 0;
    const parts = (b.children ?? []).flatMap((id) => {
      const child = this.#blocks.get(id);
      if (!child) return [];
      const { ordered } = child as { ordered?: DocxText };
      n = ordered ? Number(ordered.style?.sequence) || n + 1 : 0;
      const item = !!(ordered || child.bullet || child.todo);
      return [{ lines: this.#block(child, n), item }];
    });
    return join(parts);
  }

  #block(b: DocxBlock, n: number): string[] {
    const kind = Object.keys(b).find((k) => !META.has(k)) ?? 'undefined';
    const text = b[kind] as DocxText;
    const lines = () => lineOf(text, this.#name).split('\n');
    const item = (mark: string) => [
      ...lines().map((l, i) => (i ? '   ' : mark) + l),
      ...indent(this.inside(b), ' '.repeat(mark.startsWith('- ') ? 2 : mark.length)),
    ];
    if (kind.startsWith('heading'))
      return join([{ lines: [heading(Number(kind.slice(7)), lines().join(' '))] }, { lines: this.inside(b) }]);
    if (kind === 'bullet') return item('- ');
    if (kind === 'ordered') return item(`${n}. `);
    if (kind === 'todo') return item(text.style?.done ? '- [x] ' : '- [ ] ');
    if (kind === 'text') return join([{ lines: lines() }, { lines: this.inside(b) }]);
    if (kind === 'code') return fenced(lines());
    if (kind === 'quote') return quoted(lines());
    if (kind === 'quote_container') return quoted(this.inside(b));
    if (kind === 'table') return this.#table(b.table as { cells?: string[]; property?: { column_size?: number } });
    if (kind === 'divider') return ['---'];
    if (kind === 'file') return [missing(`file ${(b.file as { name?: string }).name ?? ''}`.trim())];
    if (kind === 'iframe') return [webPage(b.iframe as { component?: { url?: string } })];
    const held = this.inside(b);
    return held.length || HOLDERS.has(kind) ? held : [missing(kind.replaceAll('_', ' '))];
  }

  #table({ cells = [], property }: { cells?: string[]; property?: { column_size?: number } }): string[] {
    const wide = property?.column_size || cells.length || 1;
    const shown = cells.map((id) => {
      const cell = this.#blocks.get(id);
      return cell ? this.inside(cell) : [];
    });
    return table(
      Array.from({ length: Math.ceil(shown.length / wide) }, (_, r) => shown.slice(r * wide, r * wide + wide)),
    );
  }
}

/** An upgraded announcement: its blocks in any order, the root being the one of the kind `page`. */
export function docxText(blocks: DocxBlock[], name: NameOf): string {
  const page = blocks.find((b) => b.page);
  if (!page) return '';
  const title = lineOf(page.page as DocxText, name).trim();
  const body = new Docx(blocks, name).inside(page);
  return join([{ lines: title ? [heading(1, title)] : [] }, { lines: body }])
    .join('\n')
    .trim();
}

// ---- Legacy announcements ----

interface DocElement {
  textRun?: { text?: string; style?: { strikeThrough?: boolean; link?: { url?: string } } };
  docsLink?: { url?: string };
  person?: { openId?: string };
  equation?: { equation?: string };
  reminder?: { timestamp?: number; isWholeDay?: boolean };
  file?: { fileName?: string };
}
interface DocParagraph {
  elements?: DocElement[];
  style?: {
    headingLevel?: number;
    quote?: boolean;
    list?: { type?: string; indentLevel?: number; number?: number };
  };
}
interface DocBody {
  blocks?: DocBlock[] | null;
}
interface DocBlock {
  type: string;
  paragraph?: DocParagraph;
  code?: { body?: DocBody };
  callout?: { body?: DocBody };
  table?: { tableRows?: { tableCells?: { body?: DocBody }[] }[] };
  file?: { fileName?: string };
  embeddedPage?: { url?: string };
}

const words = (p: DocParagraph | undefined, name: NameOf) =>
  (p?.elements ?? [])
    .map(({ textRun, docsLink, person, equation, reminder, file }) => {
      if (textRun) return styled(textRun.text ?? '', textRun.style?.strikeThrough, textRun.style?.link?.url);
      if (docsLink) return plainUrl(docsLink.url ?? '');
      if (person) return at(name(person.openId ?? ''));
      if (reminder) return day(Number(reminder.timestamp) * 1000, reminder.isWholeDay);
      return file ? missing(`file ${file.fileName ?? ''}`.trim()) : (equation?.equation ?? '');
    })
    .join('')
    .replace(/\n$/, '');

function paragraph(p: DocParagraph, name: NameOf): { lines: string[]; item?: boolean } {
  const text = words(p, name);
  const { headingLevel, list, quote } = p.style ?? {};
  if (headingLevel && text.trim()) return { lines: [heading(headingLevel, text)] };
  if (list?.type === 'code') return { lines: fenced(text.split('\n')) };
  if (list) {
    const marks: Record<string, string> = { number: `${list.number ?? 1}. `, checkBox: '- [ ] ', checkedBox: '- [x] ' };
    const by = '   '.repeat(Math.max((list.indentLevel ?? 1) - 1, 0));
    return { lines: [by + (marks[list.type ?? ''] ?? '- ') + text], item: true };
  }
  return { lines: quote ? quoted(text.split('\n')) : text.split('\n') };
}

function docLines(body: DocBody | undefined, name: NameOf): string[] {
  return join(
    (body?.blocks ?? []).map((b) => {
      if (b.paragraph) return paragraph(b.paragraph, name);
      if (b.code) return { lines: fenced((b.code.body?.blocks ?? []).map((x) => words(x.paragraph, name))) };
      if (b.callout) return { lines: docLines(b.callout.body, name) };
      if (b.table) {
        const rows = (b.table.tableRows ?? []).map((r) => (r.tableCells ?? []).map((c) => docLines(c.body, name)));
        return { lines: table(rows) };
      }
      if (b.type === 'horizontalLine') return { lines: ['---'] };
      if (b.embeddedPage?.url) return { lines: [plainUrl(b.embeddedPage.url)] };
      if (b.file) return { lines: [missing(`file ${b.file.fileName ?? ''}`.trim())] };
      return { lines: [missing(b.type === 'gallery' ? 'image' : b.type)] };
    }),
  );
}

/** A legacy announcement: the JSON in `content`, or an empty string if nothing was ever written. */
export function docText(content: string, name: NameOf): string {
  if (!content.trim()) return '';
  const { title, body } = JSON.parse(content) as { title?: DocParagraph; body?: DocBody };
  const head = words(title, name).trim();
  return join([{ lines: head ? [heading(1, head)] : [] }, { lines: docLines(body, name) }])
    .join('\n')
    .trim();
}

/** The open_ids of everyone mentioned, in either format. */
export function peopleIn(content: unknown): string[] {
  const found = new Set<string>();
  const look = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    const { mention_user, person } = v as { mention_user?: { user_id?: string }; person?: { openId?: string } };
    const id = mention_user?.user_id ?? person?.openId;
    if (id) found.add(id);
    for (const x of Object.values(v)) look(x);
  };
  look(content);
  return [...found];
}
