// npm run test:upgrade -- <directory>: whether nothing is lost when a released version is replaced by this one (D-100).
// The directory has the source of the released version, with its dependencies installed. That version plays the
// acceptance script with its own mock services and leaves real data behind; then this version starts on the same data.
// Weekly, not with every change (weekly.yml): it needs the dependencies of the old version, which have to be downloaded.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const old = process.argv[2];
if (!old) {
  console.error('Usage: npm run test:upgrade -- <directory with a released version, after npm ci>');
  process.exit(2);
}
// Both versions and the script speak the same language.
process.env.TEAM_HARNESS_LANGUAGE = 'en';
const from = (file: string) => import(pathToFileURL(join(old, 'test/support', file)).href);
const { BrainProcess, NODE_ARGS }: typeof import('./brain.ts') = await from('brain.ts');
const { openDemo }: typeof import('./demo-stage.ts') = await from('demo-stage.ts');
const { rows }: typeof import('./lab.ts') = await from('lab.ts');
const { Script }: typeof import('./script.ts') = await from('script.ts');
const lines: typeof import('./script-lines.ts') = await from('script-lines.ts');
const { GROUPS, PEOPLE }: typeof import('./stage.ts') = await from('stage.ts');

const CLI = fileURLToPath(new URL('../../src/brain/cli.ts', import.meta.url));
let failed = 0;
function check(what: string, ok: boolean, note = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${what}${ok ? '' : `\n${note.slice(-3000)}`}`);
}

const demo = await openDemo({ real: false, platform: 'github' });
const { stage, dataDir, modelUrl, settings } = demo;
const env = { ...demo.env, TEAM_HARNESS_LANGUAGE: 'en' };
/** What has to stay: long-term access, which conversation belongs to which thread, and usage. */
const KEPT = {
  access: `SELECT subject, relation, object FROM relations WHERE subject NOT LIKE 'turn:%'`,
  conversations: 'SELECT thread_key, session_key, claude_session_id FROM topics',
  usage: 'SELECT id, session_key, commander, model, input_tokens, output_tokens FROM model_usage',
};
const kept = (sql: string) => rows(dataDir, sql).map((r) => JSON.stringify(r));

try {
  stage.grant(dataDir);
  const before = BrainProcess.start({ dataDir, modelUrl, user: PEOPLE.pm, settings, env });
  const script = new Script({ brain: before, stage, dataDir, turnMs: 180_000 });
  await script.run();
  before.kill();
  await before.exited;
  const wrong = script.checks.filter((c) => !c.ok);
  check(`the old version finished the script (${script.checks.length} checks)`, !wrong.length, JSON.stringify(wrong));
  const had = Object.entries(KEPT).map(([what, sql]) => [what, sql, kept(sql)] as const);

  const now = BrainProcess.launch(
    process.execPath,
    [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', PEOPLE.pm],
    env,
  );
  /**
   * Says something in a thread of the orders group and checks that the answer comes. It waits for that and not for the
   * end of a turn: cards of earlier turns are updated at the same time.
   */
  const ask = async (what: string, thread: string, who: string, text: string, answer: string) => {
    for (const l of [`/group ${GROUPS.orders}`, `/thread ${thread}`, `/as ${who}`]) now.send(l);
    const at = now.output.length;
    now.send(text);
    const got = await now.waitFor(new RegExp(`^\\[${thread}\\] Bot: .*${answer}`), 60_000, at).catch((e: Error) => e);
    check(what, typeof got === 'string', String(got));
  };
  const known = `(?:${lines.NOTES.known.source})`;
  // The mock model counts the messages it gets, so a new conversation would be round 1.
  const round = 'This is round (?:[2-9]|\\d\\d+) of our conversation';
  await ask('an old thread goes on with its conversation', 'bug-a', PEOPLE.dev, 'Hello again', round);
  await ask('a note taught before is used', 'finance-3', PEOPLE.pm, lines.NOTES.similar, known);
  await ask(
    'who had no write access has none',
    'bug-a',
    PEOPLE.pm,
    lines.ASK_PUSH_MORE,
    `${PEOPLE.pm} does not have write access`,
  );
  await ask('who had write access still has it', 'fix-again', PEOPLE.dev, lines.ASK_FIX, 'Opened a PR');
  now.kill();
  await now.exited;
  for (const [what, sql, was] of had) {
    const has = new Set(kept(sql));
    const lost = was.filter((r) => !has.has(r));
    check(`all ${what} is kept (${was.length})`, was.length > 0 && !lost.length, lost.join('\n'));
  }
  const usage = await new Promise<{ code: number | null; out: string }>((done) => {
    const p = spawn(process.execPath, [...NODE_ARGS, CLI, 'usage', '--data-dir', dataDir], {
      env: { ...process.env, ...env },
    });
    let out = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (b) => (out += b));
    p.on('close', (code) => done({ code, out }));
  });
  check('old usage is counted', usage.code === 0 && !/differs/.test(usage.out), usage.out);
} catch (e) {
  check('it went through', false, (e as Error).stack);
}
await demo.close();
process.exit(failed ? 1 : 0);
