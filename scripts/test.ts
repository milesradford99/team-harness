// npm test: the quick tier first (contract tests and the unit tests in src/), then, if that passes, the scenarios.
//   npm test                 everything
//   npm run test:quick       the quick tier only, at any time while changing code
//   npm test -- <files...>   only these
//   npm test -- --scenarios=2/4   the second of four parts of the scenarios, for a machine each (ci.yml)
// On Linux it runs without internet access (offline.ts), so anything that downloads fails.
// Scenarios run longest first by their last duration, so the longest is not left running alone at the end.
// Durations are kept in node_modules/.cache/; it works without them.
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { ROOT } from './governance/lib.ts';
import { offline } from './offline.ts';

const TIMES = join(ROOT, 'node_modules/.cache/test-times.json');
/**
 * How long one test of the quick tier may take. It guards against tests here waiting for the product's real
 * intervals (seconds to minutes) until nobody wants to run them any more.
 * The longest now takes about 4 seconds (a turn runs past 3 seconds and Feishu pushes again); the limit leaves
 * over twice that for a busy machine. Beyond it the run fails, naming the test and what to do.
 */
const QUICK_CASE_MS = 10_000;
/**
 * How long one scenario may take. It guards against squeezing a whole process into one, or really waiting. The
 * longest took about 34 seconds; the limit leaves nearly twice that for a busy machine.
 */
const SCENARIO_CASE_MS = 60_000;

const status = await offline([process.execPath, ...process.execArgv, ...process.argv.slice(1)]).catch((e: Error) => {
  console.error(
    `Cannot cut off internet access, so no tests were started: ${e.message}\nThis needs util-linux, iproute2 and uidmap, and unprivileged user namespaces have to be allowed.`,
  );
  return 1;
});
if (status !== undefined) process.exit(status);

// All processes started (service, pages, commands) share the compile cache. It is deleted afterwards: it is keyed
// by path, and update and install scenarios use new paths each time, so it would keep growing.
const compiled = mkdtempSync(join(tmpdir(), 'th-compiled-'));
process.env.NODE_COMPILE_CACHE = compiled;
// Tests check the Chinese interface, whatever the system language of this machine.
process.env.TEAM_HARNESS_LANGUAGE = 'zh';
process.on('exit', () => rmSync(compiled, { recursive: true, force: true }));
process.on('SIGINT', () => process.exit(130));

const times: Record<string, number> = existsSync(TIMES) ? JSON.parse(readFileSync(TIMES, 'utf8')) : {};
const ran: Record<string, number> = {};
/**
 * One core per file in the quick tier. Scenarios use only half: each starts several programs, and with all cores
 * busy they slow each other down, sometimes time out, and leave the machine unusable.
 */
const cores = Math.max(1, Math.min(availableParallelism(), Math.floor(totalmem() / 2 ** 30)));

/** Runs a batch and returns whether everything passed. */
async function batch(files: string[], caseMs = SCENARIO_CASE_MS): Promise<boolean> {
  // Files without a record (new ones) go first.
  const order = files.toSorted((a, b) => (times[b] ?? 1e9) - (times[a] ?? 1e9));
  const began = new Map<string, number>();
  const slow: string[] = [];
  let ok = true;
  const events = run({
    files: order.map((f) => join(ROOT, f)),
    concurrency: caseMs === QUICK_CASE_MS ? cores : Math.max(1, Math.ceil(cores / 2)),
    execArgv: ['--disable-warning=ExperimentalWarning'],
  });
  const fileOf = (file: string | undefined) => relative(ROOT, file ?? '');
  // A file counts as a test too, named by its path. Completed events are grouped by file, so the last one to
  // complete gives the duration of the file.
  events.on('test:dequeue', ({ name }) => {
    if (name.endsWith('.test.ts')) began.set(relative(ROOT, resolve(ROOT, name)), Date.now());
  });
  events.on('test:complete', ({ file }) => {
    const at = began.get(fileOf(file));
    if (at) ran[fileOf(file)] = Date.now() - at;
  });
  events.on('test:pass', ({ name, file, details }) => {
    if (details.type !== 'suite' && details.duration_ms > caseMs)
      slow.push(`${fileOf(file)}: ${name}, ${(details.duration_ms / 1000).toFixed(1)} s`);
  });
  events.on('test:fail', () => {
    ok = false;
  });
  const out = events.compose(new spec());
  out.pipe(process.stdout, { end: false });
  await new Promise((done) => out.on('end', done));
  if (slow.length) {
    const how =
      caseMs === QUICK_CASE_MS
        ? 'If it waits for an interval of the product, shorten that in setup(); if it really takes this long, move it to test/scenarios/.'
        : 'Shorten the intervals, or move the rules to unit tests and keep only the steps here that prove things are connected.';
    console.log(`\nTests of this tier may not take longer than ${caseMs / 1000} s:\n${slow.join('\n')}\n${how}`);
  }
  return ok && !slow.length;
}

const words = process.argv.slice(2);
const quickOnly = words.includes('--quick');
const named = words.filter((w) => !w.startsWith('--')).map((f) => relative(ROOT, f));
const all = globSync(['test/**/*.test.ts', 'src/**/*.test.ts'], { cwd: ROOT });
const isScenario = (f: string) => f.startsWith('test/scenarios/');
/**
 * Which scenarios this machine runs. They are dealt out by name and not by duration: every machine has to come to the
 * same division by itself, or a file would be left out without anyone noticing.
 */
function part(): string[] | undefined {
  const said = words.find((w) => w.startsWith('--scenarios='));
  if (!said) return undefined;
  const [, k, n] = (/^--scenarios=(\d+)\/(\d+)$/.exec(said) ?? []).map(Number);
  if (!k || !n || k > n) throw new Error(`${said}: write it as --scenarios=2/4`);
  return all
    .filter(isScenario)
    .sort()
    .filter((_, i) => i % n === k - 1);
}
const mine = part();
const started = Date.now();
const ok = mine
  ? await batch(mine)
  : named.length
    ? await batch(named)
    : (await batch(
        all.filter((f) => !isScenario(f)),
        QUICK_CASE_MS,
      )) &&
      (quickOnly || (await batch(all.filter(isScenario))));
mkdirSync(dirname(TIMES), { recursive: true });
writeFileSync(TIMES, JSON.stringify({ ...times, ...ran }, null, 1));
const top = Object.entries(ran)
  .toSorted((a, b) => b[1] - a[1])
  .slice(0, 5);
console.log(`\n${Math.round((Date.now() - started) / 1000)} s in total. Slowest files:`);
for (const [f, ms] of top) console.log(`  ${(ms / 1000).toFixed(1)} s  ${f}`);
process.exit(ok ? 0 : 1);
