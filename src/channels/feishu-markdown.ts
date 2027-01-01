// Normalizes Markdown for Feishu cards and rich text (post) messages:
// 1. Lifts indented or quoted fenced code blocks to column 0 (Feishu's markdown component drops code blocks that do
//    not start at column 0) and dedents their continuation paragraphs so 4+ leading spaces do not turn into indented
//    code blocks.
// 2. Inserts a space outside `**`/`***` where CJK/word characters meet punctuation across the delimiter, satisfying
//    CommonMark left/right-flanking rules so bold formatting renders instead of literal asterisks.
import { tr } from '../lang/index.ts';

const OPEN_FENCE = /^((?:[ \t]*>[ \t]?)+[ \t]*|[ \t]*)(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/;
const QUOTE_STEP = /^[ \t]*>[ \t]?/;
const PUNCT = /^[\p{P}\p{S}]$/u;

interface Fence {
  char: string;
  len: number;
  prefix: string;
}

interface Block {
  lines: string[];
  code: boolean;
}

const indentWidth = (s: string) => {
  let w = 0;
  for (const ch of s) w += ch === '\t' ? 4 : 1;
  return w;
};

/** Removes up to `max` columns of leading spaces/tabs without touching non-whitespace characters. */
function stripIndent(line: string, max: number): string {
  let i = 0;
  let w = 0;
  while (i < line.length && w < max) {
    const ch = line[i];
    if (ch === ' ') w += 1;
    else if (ch === '\t') w += 4;
    else break;
    i += 1;
  }
  return line.slice(i);
}

function stripContainer(line: string, prefix: string): string {
  if (!prefix) return line;
  let rest = line;
  let left = prefix;
  while (left.includes('>')) {
    const pm = QUOTE_STEP.exec(left);
    if (!pm) break;
    left = left.slice(pm[0].length);
    const lm = QUOTE_STEP.exec(rest);
    if (lm) rest = rest.slice(lm[0].length);
  }
  return stripIndent(rest, indentWidth(left));
}

function parseOpenFence(line: string) {
  const m = OPEN_FENCE.exec(line);
  if (!m) return undefined;
  const [, prefix = '', fence = '', info = ''] = m;
  // In CommonMark, a backtick fence's info string cannot contain backticks (otherwise it is inline code).
  if (fence[0] === '`' && info.includes('`')) return undefined;
  return { prefix, char: fence[0] ?? '`', len: fence.length, fence, info };
}

function closeFence(stripped: string, fence: Fence): string | undefined {
  const m = CLOSE_FENCE.exec(stripped);
  const run = m?.[1];
  return run && run[0] === fence.char && run.length >= fence.len ? run : undefined;
}

function pushLine(blocks: Block[], line: string, code: boolean) {
  const last = blocks[blocks.length - 1];
  if (last && last.code === code) last.lines.push(line);
  else blocks.push({ lines: [line], code });
}

function dedentContinuation(line: string, width: number): string | undefined {
  if (line.trim() === '') return '';
  const lead = /^[ \t]*/.exec(line)?.[0] ?? '';
  return indentWidth(lead) >= width ? stripIndent(line, width) : undefined;
}

interface SplitState {
  blocks: Block[];
  fence: Fence | undefined;
  continuation: number | undefined;
}

function stepInFence(state: SplitState, line: string, nextLine: string | undefined) {
  const fence = state.fence;
  if (!fence) return;
  const stripped = stripContainer(line, fence.prefix);
  const closed = closeFence(stripped, fence);
  if (!closed) {
    pushLine(state.blocks, fence.prefix ? stripped : line, true);
    return;
  }
  pushLine(state.blocks, fence.prefix ? closed : line, true);
  if (fence.prefix && nextLine !== undefined && nextLine.trim() !== '') pushLine(state.blocks, '', false);
  state.continuation = fence.prefix && !fence.prefix.includes('>') ? indentWidth(fence.prefix) : undefined;
  state.fence = undefined;
}

function stepOutsideFence(state: SplitState, line: string) {
  const open = parseOpenFence(line);
  if (open) {
    state.continuation = undefined;
    const last = state.blocks[state.blocks.length - 1];
    if (open.prefix && last && last.lines[last.lines.length - 1] !== '') pushLine(state.blocks, '', false);
    pushLine(state.blocks, open.prefix ? `${open.fence}${open.info}` : line, true);
    state.fence = { char: open.char, len: open.len, prefix: open.prefix };
    return;
  }
  if (state.continuation !== undefined) {
    const dedented = dedentContinuation(line, state.continuation);
    if (dedented !== undefined) {
      pushLine(state.blocks, dedented, false);
      return;
    }
    state.continuation = undefined;
  }
  pushLine(state.blocks, line, false);
}

/**
 * Splits Markdown into fenced code blocks (lifted to column 0 when indented or inside blockquotes) and ordinary text
 * segments. Top-level fenced code blocks are kept untouched.
 */
function splitBlocks(md: string): { text: string; code: boolean }[] {
  const lines = md.split('\n');
  const state: SplitState = { blocks: [], fence: undefined, continuation: undefined };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (state.fence) stepInFence(state, line, lines[i + 1]);
    else stepOutsideFence(state, line);
  }
  return state.blocks.map((b) => ({ text: b.lines.join('\n'), code: b.code }));
}

const isPunct = (ch: string) => ch !== '' && PUNCT.test(ch);
const isWord = (ch: string) => ch !== '' && !/\s/.test(ch) && !PUNCT.test(ch);

const firstChar = (s: string, at: number) => {
  const cp = s.codePointAt(at);
  return cp === undefined ? '' : String.fromCodePoint(cp);
};

const lastChar = (s: string) => {
  if (!s) return '';
  const chars = [...s];
  return chars[chars.length - 1] ?? '';
};

const countRun = (s: string, start: number, ch: string) => {
  let n = 0;
  while (s[start + n] === ch) n += 1;
  return n;
};

/** Returns the end index of a CommonMark inline code span starting at `start`, or undefined if unclosed. */
function endOfCodeSpan(line: string, start: number): number | undefined {
  const n = countRun(line, start, '`');
  let i = start + n;
  while (i < line.length) {
    if (line[i] !== '`') {
      i += 1;
      continue;
    }
    const m = countRun(line, i, '`');
    if (m === n) return i + m;
    i += m;
  }
  return undefined;
}

/** Finds the matching closing `**` or `***` on the same line, skipping inline code spans and escaped characters. */
function findCloseStars(line: string, start: number, len: number): number | undefined {
  let i = start;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = endOfCodeSpan(line, i);
      if (end !== undefined) {
        i = end;
        continue;
      }
    }
    if (ch === '*') {
      const m = countRun(line, i, '*');
      if (m === len && i > start && !/\s/.test(line[i - 1] ?? '')) return i;
      i += m;
      continue;
    }
    i += 1;
  }
  return undefined;
}

function formatBoldSpan(
  line: string,
  start: number,
  len: number,
  before: string,
): { text: string; end: number } | undefined {
  if ((len !== 2 && len !== 3) || start + len >= line.length || /\s/.test(line[start + len] ?? '')) return undefined;
  const close = findCloseStars(line, start + len, len);
  if (close === undefined) return undefined;
  const end = close + len;
  const pre = isPunct(firstChar(line, start + len)) && isWord(before) ? ' ' : '';
  const post = isPunct(lastChar(line.slice(start + len, close))) && isWord(firstChar(line, end)) ? ' ' : '';
  return { text: `${pre}${line.slice(start, end)}${post}`, end };
}

/** Adds spaces outside `**`/`***` when punctuation inside the span meets a word/CJK character outside. */
function fixBoldLine(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      out += line.slice(i, i + 2);
      i += 2;
    } else if (ch === '`') {
      const end = endOfCodeSpan(line, i);
      out += end !== undefined ? line.slice(i, end) : '`';
      i = end ?? i + 1;
    } else if (ch === '*') {
      const len = countRun(line, i, '*');
      const span = formatBoldSpan(line, i, len, lastChar(out));
      out += span ? span.text : line.slice(i, i + len);
      i = span ? span.end : i + len;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

const escapePlain = (s: string) =>
  s.replace(/!\[([^\]]*)\]\(/g, (_, alt) => `[${alt || tr`image`}](`).replace(/<(?=[a-z/])/gi, '&#60;');

function escapeCardLine(line: string): string {
  let out = '';
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      i += 1;
      continue;
    }
    const end = endOfCodeSpan(line, i);
    if (end !== undefined) {
      out += escapePlain(line.slice(plainStart, i)) + line.slice(i, end);
      i = end;
      plainStart = end;
    } else {
      i += countRun(line, i, '`');
    }
  }
  return out + escapePlain(line.slice(plainStart));
}

function normalize(md: string, escapeCard: boolean): string {
  const processLine = escapeCard ? (line: string) => fixBoldLine(escapeCardLine(line)) : fixBoldLine;
  return splitBlocks(md)
    .map((b) => (b.code ? b.text : b.text.split('\n').map(processLine).join('\n')))
    .join('\n');
}

/** Normalizes Markdown for Feishu (both card markdown elements and post `md` nodes). */
export const feishuMarkdown = (md: string) => normalize(md, false);

/**
 * Prepares Markdown for a Feishu card element: lifts indented code blocks, fixes bold flanking around punctuation,
 * turns images into links (Feishu only shows uploaded images) and escapes angle-bracket tags outside code.
 */
export const safeMarkdown = (md: string) => normalize(md, true);
