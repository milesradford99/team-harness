// npm run test:mutate checks whether the tests are any use: it breaks recently changed code in a few places, runs
// the quick tier each time, and lists the breaks no test noticed.
//   npm run test:mutate                     10 places in the lines this branch changed since origin/main
//   npm run test:mutate -- 20               20 places
//   npm run test:mutate -- <file[:line]...> only these files (or this line), changed or not
// Broken code may delete or write anything, so it runs in bubblewrap: read-only, an empty home directory, no
// network. Writes stay in memory and the working tree is untouched.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { ROOT } from './governance/lib.ts';

const SWAP: Record<string, string> = {
  ...{ '===': '!==', '!==': '===', '&&': '||', '||': '&&' },
  ...{ '<': '>=', '>': '<=', '<=': '>', '>=': '<' },
};
interface Change {
  file: string;
  line: number;
  code: string;
  how: string;
  /** The whole file once broken. */
  text: string;
}

/**
 * Replaces strings, regular expressions and comments with spaces of the same length, leaving only code. Code inside
 * ${} of a template stays.
 */
export function codeOnly(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' ';
  };
  // For each nested template, how many braces inside ${} are still open.
  const open: number[] = [];
  let i = 0;
  const skip = (pattern: RegExp) => {
    pattern.lastIndex = i;
    const end = i + (pattern.exec(text)?.[0].length ?? 1);
    blank(i, end);
    i = end;
  };
  const template = () => {
    const from = i;
    while (i < text.length && text[i] !== '`' && !text.startsWith('${', i)) i += text[i] === '\\' ? 2 : 1;
    blank(from, i);
    if (text[i] === '`') i++;
    else {
      open.push(0);
      i += 2;
    }
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"') skip(/(['"])(?:\\.|(?!\1).)*\1/y);
    else if (text.startsWith('//', i)) skip(/.*/y);
    else if (text.startsWith('/*', i)) skip(/\/\*[\s\S]*?\*\//y);
    else if (c === '/' && /(^|[(,=:[!&|?{};>]|return)\s*$/.test(out.slice(Math.max(0, i - 40), i).join('')))
      skip(/\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/\w*/y);
    else if (c === '`') {
      i++;
      template();
    } else {
      const last = open.length - 1;
      i++;
      if (last < 0) continue;
      if (c === '{') open[last] = (open[last] ?? 0) + 1;
      else if (c === '}' && open[last]) open[last] = (open[last] ?? 0) - 1;
      else if (c === '}') {
        open.pop();
        template();
      }
    }
  }
  return out.join('');
}

/**
 * The places in a file that can be broken: comparisons and and/or are reversed, if conditions negated. & and | in
 * types do not count.
 */
export function changesIn(file: string, text: string, wanted: (line: number) => boolean): Change[] {
  // Erasing types keeps the length, so positions still match. Files where that fails (enum and the like) are skipped.
  const code = codeOnly(stripTypeScriptTypes(text));
  const spots: { at: number; from: string; to: string }[] = [];
  for (const { 1: from = '', index } of code.matchAll(/ (===|!==|&&|\|\||<=|>=|<|>)(?=\s)/g))
    spots.push({ at: index + 1, from, to: SWAP[from] ?? '' });
  for (const { index } of code.matchAll(/\bif \(/g)) {
    let [end, depth] = [index + 4, 1];
    for (; depth && end < code.length; end++) depth += code[end] === '(' ? 1 : code[end] === ')' ? -1 : 0;
    const from = text.slice(index + 4, end - 1);
    spots.push({ at: index + 4, from, to: `!(${from})` });
  }
  return spots
    .sort((a, b) => a.at - b.at)
    .flatMap(({ at, from, to }) => {
      const line = text.slice(0, at).split('\n').length;
      if (!wanted(line)) return [];
      const how = to.startsWith('!(') ? 'if condition negated' : `${from} becomes ${to}`;
      const broken = text.slice(0, at) + to + text.slice(at + from.length);
      return [{ file, line, code: (text.split('\n')[line - 1] ?? '').trim(), how, text: broken }];
    });
}

const isSource = (f: string) => /^src\/.*(?<!\.test|\.d)\.ts$/.test(f);
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });

/** Lines changed since origin/main, uncommitted ones included; 0 means the whole file. */
function changedLines(): Map<string, Set<number>> {
  const lines = new Map<string, Set<number>>();
  let now = new Set<number>();
  // -M: a renamed file with the same content does not count as changed.
  for (const l of git('diff', '-U0', '-M', '--merge-base', 'origin/main', '--', 'src').split('\n')) {
    if (l.startsWith('+++ ')) {
      now = new Set();
      lines.set(l.replace('+++ b/', ''), now);
    }
    const [, from, count = '1'] = /^@@ \S+ \+(\d+)(?:,(\d+))? @@/.exec(l) ?? [];
    for (let i = 0; from && i < Number(count); i++) now.add(Number(from) + i);
  }
  for (const f of git('ls-files', '--others', '--exclude-standard', 'src').split('\n').filter(Boolean))
    lines.set(f, new Set([0]));
  return lines;
}

/**
 * Runs the quick tier in isolation and returns whether everything passed. Stops at the first failure; broken code
 * may hang, so taking longer than limitMs is a failure too.
 */
function passes(limitMs: number, change?: Change): Promise<boolean> {
  const node = dirname(dirname(process.execPath));
  // The record of durations is written in here; the real one is untouched.
  const cache = join(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const env = { HOME: homedir(), USER: 'mutate', LANG: 'C.UTF-8', PATH: `${node}/bin:/usr/local/bin:/usr/bin:/bin` };
  const args = [
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--tmpfs', '/run'],
    ...['--tmpfs', homedir(), '--ro-bind', node, node, '--ro-bind', ROOT, ROOT, '--tmpfs', cache],
    ...(change ? ['--ro-bind-data', '3', join(ROOT, change.file)] : []),
    ...['--unshare-pid', '--unshare-net', '--die-with-parent', '--clearenv'],
    ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v]),
    ...['--chdir', ROOT, 'node', '--disable-warning=ExperimentalWarning', 'scripts/test.ts', '--quick'],
  ];
  return new Promise((done, fail) => {
    const p = spawn('bwrap', args, { stdio: ['ignore', 'pipe', 'inherit', 'pipe'] });
    const timer = setTimeout(() => p.kill('SIGKILL'), limitMs);
    let said = '';
    p.stdout?.on('data', (d) => {
      said += d;
      if (/^\s*✖/m.test(said)) p.kill('SIGKILL');
    });
    p.on('error', fail);
    p.on('exit', (status) => {
      clearTimeout(timer);
      if (!change && status !== 0) console.log(said.slice(-4000));
      done(status === 0);
    });
    const file = p.stdio[3] as NodeJS.WritableStream;
    file.on('error', () => {});
    file.end(change?.text ?? '');
  });
}

async function main(words: string[]): Promise<number> {
  const count = Number(words.find((w) => /^\d+$/.test(w)) ?? 10);
  const named = words.filter((w) => !/^\d+$/.test(w));
  const changed = named.length ? new Map<string, Set<number>>() : changedLines();
  for (const w of named) {
    const [path = '', line] = w.split(':');
    const f = relative(ROOT, join(process.cwd(), path));
    if (!existsSync(join(ROOT, f))) throw new Error(`No such file: ${path}`);
    changed.set(f, new Set([...(changed.get(f) ?? []), Number(line ?? 0)]));
  }
  const all = globSync('src/**/*.ts', { cwd: ROOT })
    .filter((f) => isSource(f) && changed.has(f))
    .sort()
    .flatMap((f) => {
      const lines = changed.get(f) as Set<number>;
      return changesIn(f, readFileSync(join(ROOT, f), 'utf8'), (l) => lines.has(0) || lines.has(l));
    });
  // Picked at even distances: every file gets some, and a second run after changing the tests picks the same places.
  const step = Math.max(1, all.length / count);
  const picked = all.filter((_, i) => Math.floor(i / step) !== Math.floor((i - 1) / step));
  console.log(`The changed code has ${all.length} conditions; ${picked.length} picked.`);
  if (!picked.length) return 0;
  const started = Date.now();
  if (!(await passes(300_000))) throw new Error('The quick tier fails even before anything is broken. Fix that first');
  // Four times the usual duration: a busy machine is slower, but not by that much.
  const limitMs = (Date.now() - started) * 4;
  const missed: Change[] = [];
  for (const [i, c] of picked.entries()) {
    const found = !(await passes(limitMs, c));
    if (!found) missed.push(c);
    console.log(`${i + 1}/${picked.length} ${found ? 'noticed' : 'MISSED '}  ${c.file}:${c.line}  ${c.how}  ${c.code}`);
  }
  if (!missed.length) return 0;
  console.log(`
${missed.length} breaks were not noticed by the quick tier. For each, pick one:
- It is a rule: add a unit test in src/ and run this again.
- A scenario test notices it (it takes real processes or a sandbox to get there): name the scenario in the PR.
- Breaking it makes no difference: the condition is probably not needed. Delete it.`);
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
