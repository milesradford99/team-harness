// Checks the repository: the registers of invariants and decisions agree with the rest, enforced invariants really
// have tests, length and links of documents,
// module dependencies (modules.ts), differences between the modes (modes.ts), wording (copy.ts), translation
// (lang.ts, translated.ts), the menu of the admin console (nav.ts), how many slow tests there are (tests.ts),
// the design principles (principles.ts).
// Lists every problem and exits with 1. The names of columns and states are those of the Chinese registers.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCopy } from './copy.ts';
import { checkLang } from './lang.ts';
import { DEC_RE, decisions, INV_RE, ids, invariants, ROOT, type Row, read, walk } from './lib.ts';
import { checkModes } from './modes.ts';
import { checkContractChanges, checkContractsTypeOnly, checkFileMaps, checkModules } from './modules.ts';
import { checkNav } from './nav.ts';
import { checkPrinciples } from './principles.ts';
import { checkTests } from './tests.ts';
import { checkTranslated } from './translated.ts';

const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

function unique(kind: string, list: string[]) {
  const seen = new Set<string>();
  for (const id of list) {
    if (seen.has(id)) fail(`${kind}: ${id} appears twice`);
    seen.add(id);
  }
  return seen;
}

// 1. The register of invariants
const inv = invariants();
const invIds = unique(
  'Invariants',
  inv.map((r) => r['ID']),
);
for (const r of inv) {
  if (!/^INV-\d{2}$/.test(r['ID'])) fail(`Not a valid invariant number: ${r['ID']} (expected INV-NN)`);
  if (!r['规则'] || !r['为什么'] || !r['检查']) fail(`${r['ID']}: 规则, 为什么 and 检查 all have to be filled in`);
  if (!/^(强制|计划 #\d+)$/.test(r['状态']))
    fail(`${r['ID']}: 状态 has to be "强制" or "计划 #<issue>", not "${r['状态']}"`);
}

// 2. The register of decisions: one row per subject. 含 lists older numbers merged into the row, which stay as
//    valid as its ID (D-40)
const dec = decisions();
const absorbed = (r: Row) => ids(r['含'] ?? '', DEC_RE);
const decIds = unique(
  'Decisions',
  dec.flatMap((r) => [r['ID'], ...absorbed(r)]),
);
const rowOf = (id: string) => dec.find((r) => r['ID'] === id || absorbed(r).includes(id));
for (const r of dec) {
  if (!/^D-\d{2,3}[a-z]?$/.test(r['ID'])) fail(`Not a valid decision number: ${r['ID']} (expected D-NN)`);
  if (!['已定', '提议'].includes(r['状态'])) fail(`${r['ID']}: 状态 has to be "已定" or "提议", not "${r['状态']}"`);
}
// In the documents by subject, each "## D-NN title" section is one decision (or several numbers together): the
// number is in the register, appears once, and the 出处 of its row links to the document.
const topics = walk([]).filter((p) => /^docs\/decisions\/(?!README|TEMPLATE)[^/]+\.md$/.test(p));
const sections = topics.flatMap((f) =>
  [...read(f).matchAll(/^## (.+)$/gm)].flatMap(([, title = '']) => {
    const found = ids(title.split(' ')[0] ?? '', DEC_RE);
    if (!found.length) fail(`${f}: "${title}" does not start with a decision number (see TEMPLATE.md)`);
    return found.map((id) => ({ id, name: f.slice('docs/decisions/'.length) }));
  }),
);
unique(
  'Decisions in the documents by subject',
  sections.map((s) => s.id),
);
for (const { id, name } of sections) {
  const row = rowOf(id);
  if (!row) fail(`docs/decisions/${name}: ${id} is not in the register`);
  else if (!row['出处'].includes(`](${name})`)) fail(`${id}: 出处 in the row of ${row['ID']} does not link to ${name}`);
}
for (const r of dec) {
  const own = [r['ID'], ...absorbed(r)];
  for (const [, name] of r['出处'].matchAll(/\]\(([^/)]+\.md)\)/g))
    if (!sections.some((s) => s.name === name && own.includes(s.id)))
      fail(`${r['ID']}: 出处 links to ${name}, which has no section for this row`);
}

// 3. Numbers mentioned in documents exist
const docs = [
  'docs/design.md',
  'docs/evidence.md',
  'AGENTS.md',
  'ROADMAP.md',
  'docs/acceptance.md',
  'docs/architecture/README.md',
  'docs/architecture/invariants.md',
  'docs/architecture/security.md',
  'docs/architecture/README.en.md',
  'docs/architecture/invariants.en.md',
  'docs/architecture/security.en.md',
  ...walk([]).filter((p) => /^docs\/(decisions|modules)\/.+\.md$/.test(p)),
];
for (const f of docs) {
  const text = read(f);
  for (const i of ids(text, INV_RE)) if (!invIds.has(i)) fail(`${f} mentions ${i}, which does not exist`);
  for (const d of ids(text, DEC_RE))
    if (!decIds.has(d) && !/^D-(NN|xx)$/.test(d)) fail(`${f} mentions ${d}, which does not exist`);
}

// 4. 模块 only names modules that exist (D-33): docs/modules/<name>.md, or architecture and process
const modules = new Set([
  ...walk([])
    .filter((p) => /^docs\/modules\/[^/]+\.md$/.test(p))
    .map((p) => p.slice('docs/modules/'.length, -3)),
  'architecture',
  'process',
]);
const modNames = (cell: string) => cell.split(/[、,，\s]+/).filter(Boolean);
for (const r of inv)
  for (const m of modNames(r['模块'] ?? '')) if (!modules.has(m)) fail(`${r['ID']}: there is no module "${m}"`);
for (const r of inv) if (!r['模块']) fail(`${r['ID']}: 模块 is empty`);
for (const r of dec) {
  if (!r['模块']) fail(`${r['ID']}: 模块 is empty`);
  for (const m of modNames(r['模块'] ?? '')) if (!modules.has(m)) fail(`${r['ID']}: there is no module "${m}"`);
  if ([...r['决定']].length > 200)
    fail(
      `${r['ID']}: 决定 has ${[...r['决定']].length} characters, more than 200. Move details to the module's document or the one by subject`,
    );
}

// 5. Length (D-33): documents everyone has to read stay short. Counted in characters, one per Chinese character.
const LIMITS: [RegExp, number][] = [
  [/^AGENTS\.md$/, 2500],
  [/^ROADMAP\.md$/, 2500],
  [/^docs\/architecture\/README\.md$/, 8000],
  [/^docs\/modules\/[^/]+\.md$/, 6000],
];
for (const f of walk(['.git', 'node_modules'])) {
  const lim = LIMITS.find(([re]) => re.test(f));
  if (!lim) continue;
  const n = [...read(f)].length;
  if (n > lim[1])
    fail(
      `${f} has ${n} characters, more than ${lim[1]}. Split the module, or move details to the decisions by subject or the code`,
    );
}

// 6. Relative links lead to files that exist
for (const f of walk(['.git', 'node_modules']).filter((p) => p.endsWith('.md'))) {
  const text = read(f)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '');
  for (const [, target = ''] of text.matchAll(/(?:\]\(|\bsrc(?:set)?=")([^)\s"]+)[)"]/g)) {
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = decodeURIComponent(target.split('#')[0] ?? '');
    if (!path) continue;
    const abs = join(ROOT, f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '', path);
    if (!existsSync(abs)) fail(`${f}: ${target} links to a file that does not exist`);
  }
}

// 7. Invariants mentioned in code exist, and enforced ones are mentioned by a test
const SKIP = ['.git', 'node_modules', 'docs', 'scripts/governance', '.github', 'AGENTS.md', 'ROADMAP.md', 'README.md'];
const isTest = (p: string) => /(^|\/)(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
const testedBy = new Map<string, string[]>();
for (const f of walk(SKIP)) {
  let text: string;
  try {
    text = readFileSync(join(ROOT, f), 'utf8');
  } catch {
    continue;
  }
  for (const i of ids(text, INV_RE)) {
    if (!invIds.has(i)) fail(`${f} mentions ${i}, which does not exist`);
    if (isTest(f)) testedBy.set(i, [...(testedBy.get(i) ?? []), f]);
  }
}
for (const r of inv) {
  if (r['状态'] === '强制' && !testedBy.has(r['ID'])) fail(`${r['ID']} is "强制", but no test file mentions it`);
}

// 8. Dependencies between modules (rules and table in modules.ts)
checkModules(fail);
checkFileMaps(fail);
checkContractsTypeOnly(fail);
checkContractChanges(fail, (msg) => console.log(msg));

// 9. Differences between the modes are only written where they are registered
checkModes(fail);

// 10. Text people see follows docs/style.md
checkCopy(fail);
checkLang(fail);
checkTranslated(fail);

// 11. The menu of the admin console (nav.ts)
checkNav(fail);

// 12. How many slow tests there are, and whether the lock file matches (tests.ts)
checkTests(fail);

// 13. The design principles hold (principles.ts)
checkPrinciples(fail);

// Result
const enforced = inv.filter((r) => r['状态'] === '强制').length;
if (errors.length) {
  console.error(`Checks failed (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`Checks passed: ${inv.length} invariants (${enforced} enforced), ${dec.length} decisions.`);
