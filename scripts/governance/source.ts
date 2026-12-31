// A small scanner for TypeScript source: finds comments, strings, template strings and regular expressions, including
// those inside `${}`. Used by the wording check (copy.ts), the translation check (lang.ts) and
// the principles (principles.ts). Knows nothing else about
// the language.

export interface Piece {
  kind: 'comment' | 'string' | 'template' | 'regex';
  start: number;
  end: number;
  /** For template strings: the name right before it, as in tr`…`, and the source of its texts and of its holes. */
  tag?: string;
  texts?: string[];
  holes?: string[];
}

/** Every piece in the source, in order; pieces inside the holes of a template come after that template. */
export function pieces(source: string): Piece[] {
  const out: Piece[] = [];
  scan(source, 0, false, out);
  return out.sort((a, b) => a.start - b.start);
}

/** Removes comments and leaves code and strings; the number of lines stays the same. */
export function withoutComments(source: string): string {
  let out = '';
  let at = 0;
  for (const { kind, start, end } of pieces(source)) {
    if (kind !== 'comment') continue;
    out += source.slice(at, start) + source.slice(start, end).replace(/[^\n]/g, '');
    at = end;
  }
  return out + source.slice(at);
}

/** Scans from start to the end of the source or, inside a hole, past its closing brace; returns where it stopped. */
function scan(s: string, start: number, inHole: boolean, out: Piece[]): number {
  let last = '';
  let word = '';
  let depth = 1;
  for (let i = start; i < s.length; ) {
    const c = s[i] as string;
    const add = (kind: Piece['kind'], end: number) => {
      out.push({ kind, start: i, end });
      if (kind !== 'comment') [last, word] = [c, ''];
      i = end;
    };
    if (s.startsWith('//', i)) add('comment', s.indexOf('\n', i) < 0 ? s.length : s.indexOf('\n', i));
    else if (s.startsWith('/*', i)) add('comment', s.indexOf('*/', i) + 2);
    else if (c === "'" || c === '"') add('string', quoted(s, i, c));
    else if (c === '/' && (last === '' || /[(,=:[!&|?{};>]/.test(last) || word === 'return'))
      add('regex', quoted(s, i, c));
    else if (c === '`') {
      i = template(s, i, word, out);
      [last, word] = [c, ''];
    } else {
      if (inHole && c === '{') depth++;
      if (inHole && c === '}' && --depth === 0) return i + 1;
      if (/\w/.test(c)) word = /\w/.test(s[i - 1] ?? '') ? word + c : c;
      else if (/\S/.test(c)) word = '';
      if (/\S/.test(c)) last = c;
      i++;
    }
  }
  return s.length;
}

/** Where a string or a regular expression ends; a / may appear inside the [] of a regular expression. */
function quoted(s: string, start: number, quote: string): number {
  let inClass = false;
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (quote === '/' && s[i] === '[') inClass = true;
    else if (s[i] === ']') inClass = false;
    else if (s[i] === '\n' || (s[i] === quote && !inClass)) return i + 1;
  }
  return s.length;
}

function template(s: string, start: number, tag: string, out: Piece[]): number {
  const texts: string[] = [];
  const holes: string[] = [];
  let from = start + 1;
  let i = from;
  for (; i < s.length && s[i] !== '`'; i++) {
    if (s[i] === '\\') i++;
    else if (s.startsWith('${', i)) {
      texts.push(s.slice(from, i));
      from = scan(s, i + 2, true, out);
      holes.push(s.slice(i + 2, from - 1));
      i = from - 1;
    }
  }
  texts.push(s.slice(from, i));
  out.push({ kind: 'template', start, end: i + 1, tag, texts, holes });
  return i + 1;
}
