// Small tools shared by these scripts: reading the Markdown tables of a fixed format in this repository.
// They only use what Node has built in (Node runs .ts directly) and add no dependencies.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath rather than URL.pathname, which does not decode %20 or Chinese, so nothing would be found in a
// directory whose name has either.
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

// The columns of the two registers. Listing them keeps values looked up by column a string under
// noUncheckedIndexedAccess.
type Column = 'ID' | '模块' | '规则' | '为什么' | '出处' | '检查' | '状态' | '主题' | '含' | '决定';
export type Row = Record<Column, string> & Record<string, string | undefined>;

/** Finds the first table whose first column is firstHeader and returns each row by column name. */
function parseTable(md: string, firstHeader: string): Row[] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => cells(l)[0] === firstHeader);
  if (start < 0) throw new Error(`No table whose header starts with "${firstHeader}"`);
  const headers = cells(lines[start] ?? '');
  const rows: Row[] = [];
  for (let i = start + 2; i < lines.length && (lines[i] ?? '').trim().startsWith('|'); i++) {
    const c = cells(lines[i] ?? '');
    const row: Record<string, string> = {};
    headers.forEach((h, j) => {
      row[h] = c[j] ?? '';
    });
    rows.push(row as Row);
  }
  return rows;
}

function cells(line: string): string[] {
  const t = line.trim();
  if (!t.startsWith('|')) return [];
  return t
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((s) => s.trim());
}

export const INV_RE = /INV-\d{2}/g;
export const DEC_RE = /D-\d{2,3}[a-z]?/g;

export function ids(text: string, re: RegExp): string[] {
  return [...new Set(text.match(re) ?? [])];
}

/** Lists the files in the repository (relative paths), without directories starting with one of skip. */
export function walk(skip: string[], dir = ROOT): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const rel = relative(ROOT, abs);
    if (skip.some((s) => rel === s || rel.startsWith(`${s}/`))) continue;
    if (statSync(abs).isDirectory()) out.push(...walk(skip, abs));
    else out.push(rel);
  }
  return out;
}

export function invariants(): Row[] {
  return parseTable(read('docs/architecture/invariants.md'), 'ID');
}

export function decisions(): Row[] {
  return parseTable(read('docs/decisions/README.md'), 'ID');
}

/**
 * Which files this branch changed since its base, and how many lines in each. Undefined when the base is not
 * available (a shallow clone).
 */
export function changedSince(): { file: string; lines: number }[] | undefined {
  try {
    return git('diff', '--numstat', '--no-renames', mergeBase())
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [added, removed, file] = l.split('\t') as [string, string, string];
        return { file, lines: (Number(added) || 0) + (Number(removed) || 0) };
      });
  } catch {
    return undefined;
  }
}

export const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** Where this branch left its base. */
export function mergeBase(): string {
  const base = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main';
  return git('merge-base', base, 'HEAD').trim();
}
