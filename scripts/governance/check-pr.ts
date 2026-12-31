// Checks PR descriptions (D-71). The maintainer judges a change by its description, so the required sections have
// to be there and the size may not be understated.
// What goes into each section is in .github/pull_request_template.md. The headings are English; the Chinese ones used
// before work as well.
// Whether it is true is up to the author; a program cannot tell.
// In GitHub Actions the PR is read from GITHUB_EVENT_PATH. To try it locally: npm run check:pr -- <description file>.
// Problems are only reported for a draft; once it is ready for review they fail the check.
import { readFileSync } from 'node:fs';
import { changedSince } from './lib.ts';
import { testNotes } from './tests.ts';

const SIZES = { small: '小', medium: '中', large: '大' } as const;
/** The headings and fields, each with its Chinese form. */
const NAMES = {
  Summary: '结论',
  Size: '改动大小',
  'Needs your attention': '需要你看',
  Related: '关联',
  'How it was checked': '怎么验证',
  'Final design': '最终方案',
  'Decisions made by the agent': 'agent 做的决定',
  'Long-term effect on the architecture': '对架构的长期影响',
  Research: '调研依据',
  Coverage: '覆盖面',
} as const;
type Name = keyof typeof NAMES;
const DETAIL = [
  'Final design',
  'Decisions made by the agent',
  'Long-term effect on the architecture',
  'Research',
  'Coverage',
] as const;
/** Our own repository and conversations are not outside sources. */
const OURS = /^https?:\/\/(github\.com\/milesradford99\/|claude\.ai\/)/;
/** With more changed lines than this in src/ (tests and notes aside), a change is not small. */
const SMALL_LINES = 200;
/** Touching these makes a change large: module contracts, dependency rules, invariants. */
const LARGE = /^(src\/contracts\/.+\.ts|scripts\/governance\/modules\.ts|docs\/architecture\/invariants\.md)$/;

function input(): { body: string; draft: boolean } {
  const file = process.argv[2];
  if (file) return { body: readFileSync(file, 'utf8'), draft: false };
  if (!process.env.GITHUB_EVENT_PATH) {
    console.error('Usage: npm run check:pr -- <file with the PR description>');
    process.exit(2);
  }
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  return { body: pr?.body ?? '', draft: !!pr?.draft };
}

const { body, draft } = input();
const text = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '');
const errors: string[] = [];

/** The text under a second-level heading; undefined if there is no such section. */
function section(name: Name): string | undefined {
  const parts = text.split(/^## +/m).slice(1);
  const part = parts.find((p) => ([name, NAMES[name]] as string[]).includes(p.split('\n', 1)[0]?.trim() ?? ''));
  return part?.slice(part.indexOf('\n') + 1).trim();
}

/** Whether anything is left without the table header, separator row and punctuation. */
function filled(s: string): boolean {
  const lines = s.split('\n');
  const rule = lines.findIndex((l) => /^\|[\s:|-]+\|$/.test(l.trim()));
  const kept = rule > 0 ? lines.filter((_, i) => i !== rule && i !== rule - 1) : lines;
  return /[\p{L}\p{N}]/u.test(kept.join(''));
}

function need(name: Name) {
  const s = section(name);
  if (s === undefined) errors.push(`The section "## ${name}" is missing`);
  else if (!filled(s)) errors.push(`The section "${name}" is empty`);
}

const field = (name: Name) =>
  section('Summary')
    ?.match(new RegExp(`^- \\*\\*(?:${name}|${NAMES[name]})\\*\\*[:：][ \\t]*(.*)$`, 'm'))?.[1]
    ?.trim() ?? '';

need('Summary');
need('How it was checked');
if (section('Summary') && !filled(section('Summary')?.replace(/^- \*\*.*$/gm, '') ?? ''))
  errors.push('"Summary" has to start with two or three sentences');
for (const f of ['Needs your attention', 'Related'] as const)
  if (!field(f)) errors.push(`"${f}" is not filled in; write "None" if there is nothing`);

const said = field('Size').toLowerCase();
const size = (Object.keys(SIZES) as (keyof typeof SIZES)[]).find(
  (s) => said.startsWith(s) || said.startsWith(SIZES[s]),
);
if (!size) errors.push('"Size" has to be small, medium or large');

// Is the size understated?
const changed = changedSince();
if (!changed) console.log('The base branch is not available, so the size was not checked');
if (changed && size) {
  const large = changed.filter((c) => LARGE.test(c.file)).map((c) => c.file);
  const lines = changed
    .filter((c) => /^src\/.+\.ts$/.test(c.file) && !c.file.endsWith('.test.ts'))
    .reduce((n, c) => n + c.lines, 0);
  if (large.length && size !== 'large') errors.push(`${large.join(', ')} changed, so this is large, not "${size}"`);
  else if (lines > SMALL_LINES && size === 'small')
    errors.push(`${lines} lines changed in src/, more than ${SMALL_LINES}, so this is at least medium`);
}

if (changed)
  errors.push(...testNotes(changed, size, field('Needs your attention'), section('How it was checked') ?? ''));

if (size && size !== 'small') {
  for (const name of DETAIL) need(name);
  const research = section('Research') ?? '';
  const links = [...research.matchAll(/https?:\/\/[^\s)>|]+/g)].map((m) => m[0]);
  if (!links.some((l) => !OURS.test(l)) && !/^(?:不适用：|Not applicable: ?)\S/m.test(research)) {
    errors.push(
      '"Research" needs at least one outside link that was opened and read; if there is nothing to look up, write "Not applicable: " and why',
    );
  }
  if (size === 'large' && !/D-\d{2,3}/.test(field('Related')))
    errors.push('A large change has to name its decision D-xx in "Related"');
}

if (!errors.length) console.log(`PR description passed (${size}).`);
else {
  console.error(
    draft
      ? 'The PR description is not complete (fine for a draft; finish it before it is ready for review):'
      : 'The PR description failed:',
  );
  for (const e of errors) console.error(`  - ${e}`);
  if (!draft) process.exit(1);
}
