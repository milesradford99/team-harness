// Tests do not grow unnoticed: the slower a tier, the more its number matters. The rules are in test/CLAUDE.md.
import { git, mergeBase, read, walk } from './lib.ts';

/**
 * How many tests each tier may have. It guards against every change adding a few slow ones, until after a year a
 * full run takes tens of minutes and writes several GB again.
 * The numbers are the counts when the limits were set (409 and 249) plus about 3% and 10%: a scenario takes about 4 seconds
 * and writes about 2 MB on average, a contract test far less.
 * Unit tests in src/ take milliseconds and have no limit. At the limit npm run verify fails and says which to
 * delete first; only the maintainer raises it.
 */
const LIMITS = { 'test/scenarios/': 420, 'test/contracts/': 275 };
const HERE = 'scripts/governance/tests.ts';

/** How many tests a file has; one inside a loop counts once. */
export const casesIn = (text: string) => [...text.matchAll(/^\s*(?:it|test)(?:\.\w+)?\(/gm)].length;

export function checkTests(fail: (msg: string) => void) {
  const files = walk(['.git', 'node_modules']).filter((f) => f.endsWith('.test.ts'));
  for (const [dir, most] of Object.entries(LIMITS)) {
    const n = files.filter((f) => f.startsWith(dir)).reduce((sum, f) => sum + casesIn(read(f)), 0);
    if (n > most)
      fail(
        `${dir} has ${n} tests, more than ${most}. First move rules and combinations to unit tests in src/ and delete duplicates; ` +
          `if all of them really have to stay, ask the maintainer in "Needs your attention" of the PR to raise the limit in ${HERE}`,
      );
  }
  // npm ci fails when the two files differ, and then users can neither install nor update. The tests do not
  // really install, so it is checked here.
  const kinds = ['dependencies', 'devDependencies'] as const;
  const [own, lock] = [JSON.parse(read('package.json')), JSON.parse(read('package-lock.json')).packages['']];
  for (const k of kinds)
    if (JSON.stringify(Object.entries(own[k] ?? {}).sort()) !== JSON.stringify(Object.entries(lock[k] ?? {}).sort()))
      fail(
        `${k} differs between package-lock.json and package.json, so npm ci would fail. Run npm install --package-lock-only`,
      );
}

/**
 * What a PR description has to say: why a slow tier got more tests, that the maintainer should look at a raised
 * limit, and the result of breaking the code on purpose when conditions changed.
 */
export function testNotes(
  changed: { file: string; lines: number }[],
  size: string | undefined,
  attention: string,
  checked: string,
): string[] {
  const errors: string[] = [];
  const base = mergeBase();
  const before = (f: string) => {
    try {
      return git('show', `${base}:${f}`);
    } catch {
      return '';
    }
  };
  const now = (f: string) => {
    try {
      return read(f);
    } catch {
      return '';
    }
  };
  const more = changed
    .filter((c) => /^test\/scenarios\/.+\.test\.ts$/.test(c.file))
    .reduce((n, c) => n + casesIn(now(c.file)) - casesIn(before(c.file)), 0);
  if (more > 0 && !/(?:新增场景|New scenarios)[：:]\s*\S/.test(checked))
    errors.push(
      `${more} more scenario tests: write "New scenarios:" in "How it was checked", with the problem each one finds and why unit and contract tests cannot`,
    );
  const limits = (text: string) => /LIMITS = (\{.*?\});?$/ms.exec(text)?.[1];
  for (const [file, name, chinese] of [
    [HERE, 'Test limit', '测试上限'],
    ['scripts/governance/prompt-limits.ts', 'Prompt limit', '提示词上限'],
  ] as const) {
    const [was, is] = [limits(before(file)), limits(now(file))];
    if (was && was !== is && !attention.includes(name) && !attention.includes(chinese))
      errors.push(
        `The limit in ${file} changed: write "${name}" in "Needs your attention", from how many to how many and why nothing can be deleted`,
      );
  }
  const logic = changed.some((c) => /^src\/.+(?<!\.test|\.d)\.ts$/.test(c.file));
  if (logic && size !== 'small' && !/改坏|broke/.test(checked))
    errors.push(
      'A medium or large change touches code in src/: write in "How it was checked" how many places npm run test:mutate broke and how many were noticed',
    );
  return errors;
}
