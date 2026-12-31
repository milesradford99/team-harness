// Translations (D-123): every tr`…` in the code has its Chinese in src/lang/zh/<module>.json, and nothing else is
// in there.
// A module counts as translated once it has a table; from then on its strings and comments must be in English.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, read, walk } from './lib.ts';
import { pieces } from './source.ts';

const TABLES = 'src/lang/zh';
const CHINESE = /[\u3000-\u303f\u4e00-\u9fff，：；（）？！]/;

/** Files that may have Chinese in their strings. */
const MAY_HAVE_CHINESE: Record<string, string> = {
  'src/config/template.ts': 'Finds commits made by earlier versions by their Chinese titles',
  'src/policy/grants.ts': 'The command `grant … 业务` keeps working',
  'src/session/front-guide.ts': 'Examples of answering a Chinese message in Chinese',
  'src/tools/vendors/opencli-sites.ts': 'Commands that search Chinese websites for Chinese words',
};

interface Text {
  key: string;
  /** Holes a translation must use: all of them except plural(…), which only English needs. */
  needed: number[];
}

/** Escapes as they appear in a template string, resolved the way JavaScript does. */
const cooked = (raw: string) => raw.replace(/\\(.)/gs, (_, c: string) => ({ n: '\n', t: '\t' })[c] ?? c);

/** Texts marked for translation in a source file. */
export function textsIn(source: string): Text[] {
  return pieces(source)
    .filter((p) => p.tag === 'tr' || p.tag === 'trHtml')
    .map(({ texts = [], holes = [] }) => ({
      key: texts.map(cooked).reduce((key, t, i) => `${key}{${i - 1}}${t}`),
      needed: holes.flatMap((h, i) => (h.startsWith('plural(') ? [] : [i])),
    }));
}

const holesOf = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));

/** What is wrong with one module's table, given the texts its code uses. */
export function tableProblems(texts: Text[], table: Record<string, string>): string[] {
  const used = new Set(texts.map((t) => t.key));
  const missing = texts.flatMap(({ key, needed }) => {
    const zh = Object.hasOwn(table, key) ? table[key] : undefined;
    if (!zh) return [`has no Chinese for ${JSON.stringify(key)}`];
    const [there, all] = [holesOf(zh), holesOf(key)];
    const lost = needed.filter((n) => !there.includes(n));
    const wrong = there.filter((n) => !all.includes(n));
    if (lost.length) return [`leaves out {${lost.join('}, {')}} in ${JSON.stringify(zh)}`];
    return wrong.length ? [`uses {${wrong.join('}, {')}}, which does not exist, in ${JSON.stringify(zh)}`] : [];
  });
  const stale = Object.keys(table).filter((key) => !used.has(key));
  return [...new Set(missing), ...stale.map((key) => `has an entry the code no longer uses: ${JSON.stringify(key)}`)];
}

export function checkLang(fail: (msg: string) => void) {
  const sources = walk(['.git', 'node_modules', 'dist']).filter(
    (f) => /^src\/.+\.ts$/.test(f) && !f.endsWith('.test.ts'),
  );
  const modules = [...new Set(sources.map((f) => f.split('/')[1] as string))].filter((m) => m !== 'lang');
  const meanings = new Map<string, { zh: string; file: string }>();
  for (const m of modules) {
    const file = `${TABLES}/${m}.json`;
    const files = sources.filter((f) => f.startsWith(`src/${m}/`));
    const texts = files.flatMap((f) => textsIn(read(f)));
    if (!existsSync(join(ROOT, file))) {
      if (texts.length) fail(`src/${m} uses tr but has no ${file}`);
      continue;
    }
    const table: Record<string, string> = JSON.parse(read(file));
    for (const problem of tableProblems(texts, table)) fail(`${file} ${problem}`);
    for (const [key, zh] of Object.entries(table)) {
      const other = meanings.get(key);
      if (other && other.zh !== zh)
        fail(
          `${JSON.stringify(key)} is “${other.zh}” in ${other.file} but “${zh}” in ${file}; reword the English of one`,
        );
      meanings.set(key, { zh, file });
    }
    for (const f of files) checkEnglish(f, fail);
  }
  for (const f of readdirSync(join(ROOT, TABLES)))
    if (!modules.includes(f.replace(/\.json$/, ''))) fail(`${TABLES}/${f} does not belong to any module`);
}

/** Regular expressions may match Chinese: people still type it. */
function checkEnglish(file: string, fail: (msg: string) => void) {
  const source = read(file);
  for (const { kind, start, end, texts } of pieces(source)) {
    if (kind === 'regex' || (kind !== 'comment' && MAY_HAVE_CHINESE[file])) continue;
    const hit = (texts?.join('') ?? source.slice(start, end)).split('\n').find((l) => CHINESE.test(l));
    if (hit) fail(`${file}:${source.slice(0, start).split('\n').length} has Chinese in a ${kind}: ${hit.trim()}`);
  }
}
