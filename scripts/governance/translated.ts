// English versions of documents (D-123): README, the guides, the architecture, the design
// principles and the findings. The Chinese comes first; the last
// line of each English file records which Chinese text it was checked against, so a change to only the Chinese is
// noticed. After updating the English: npm run docs:english
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, read, walk } from './lib.ts';

const STAMP = /\n<!-- English version of (\S+) at (\w+) -->\n$/;

/** Chinese file → its English version. */
export function versions(files: string[]): [zh: string, en: string][] {
  const guides = files.filter((f) => /^docs\/guides\/[^/]+\.md$/.test(f) && !f.endsWith('.en.md'));
  const architecture = ['README', 'invariants', 'security', 'sessions'].map((f) => `architecture/${f}`);
  const about = [...architecture, 'design', 'evidence'].map((f) => `docs/${f}.md`);
  const zh = [...guides, ...about];
  return [['README.zh-CN.md', 'README.md'], ...zh.map((f): [string, string] => [f, f.replace(/\.md$/, '.en.md')])];
}

const mark = (zh: string, text: string) =>
  `\n<!-- English version of ${zh} at ${createHash('sha256').update(text).digest('hex').slice(0, 12)} -->\n`;

/** The English version, marked as checked against this Chinese text. */
export const stamp = (zh: string, chinese: string, english: string) =>
  `${english.replace(STAMP, '\n').trimEnd()}\n${mark(zh, chinese)}`;

const headings = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, '')
    .match(/^#+ /gm)
    ?.join('') ?? '';

/** What is wrong with an English version, if anything. */
export function outdated(zh: string, chinese: string, en: string, english: string | undefined): string | undefined {
  if (english === undefined) return `${zh} has no English version; write ${en}, then run npm run docs:english`;
  if (headings(chinese) !== headings(english)) return `${en} does not have the same sections as ${zh}`;
  if (STAMP.exec(english)?.[0] === mark(zh, chinese)) return;
  return `${zh} changed after ${en} was last checked; update the English, then run npm run docs:english`;
}

const contentOf = (f: string) => (existsSync(join(ROOT, f)) ? read(f) : undefined);

export function checkTranslated(fail: (msg: string) => void) {
  const files = walk(['.git', 'node_modules', 'dist']);
  const pairs = versions(files);
  for (const [zh, en] of pairs) {
    const problem = outdated(zh, read(zh), en, contentOf(en));
    if (problem) fail(problem);
  }
  const known = new Set(pairs.map(([, en]) => en));
  for (const f of files) if (f.endsWith('.en.md') && !known.has(f)) fail(`${f} has no Chinese original`);
}

if (import.meta.main) {
  for (const [zh, en] of versions(walk(['.git', 'node_modules', 'dist']))) {
    const text = contentOf(en);
    if (text !== undefined) writeFileSync(join(ROOT, en), stamp(zh, read(zh), text));
  }
}
