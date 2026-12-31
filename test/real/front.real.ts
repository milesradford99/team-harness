// How well a real model hands out work as the front desk (D-69). Uses real model quota, is not part of npm test or CI,
// and exits without a key.
//
//   TH_MODEL_KEY=… npm run test:real:front                         all 55 cases
//   TH_MODEL_KEY=… npm run test:real:front -- 'pass on' approval    only the kinds with these words
//   Other environment variables are in test/support/real-model.ts; TH_REAL_RESULTS appends the results to this JSONL
//   file.
//
// The session layer, prompts, tools and Claude Code are all real, and the front desk can read the two sample
// repositories; tasks are fake, and only whether they were handed out correctly counts.
// Claude Code is not sandboxed, has only the tools to read files and uses a temporary configuration directory. After
// changing src/session/front-guide.ts, run this and compare the results before and after.
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { createExecutor, Snapshots } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { drivers, longAgo, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { realModelFromEnv } from '../support/real-model.ts';
import { CASES, type FrontCase } from './front-cases.ts';

const PARALLEL = 4;
const TURN_MS = 3 * 60_000;
const PM = 'pm-bob';

const model = realModelFromEnv();
const root = mkdtempSync(join(homedir(), '.th-front-'));
const dir = (name: string) => mkdtempSync(join(root, name));
const code = dir('ws-');
for (const repo of ['order-service', 'payment-service'])
  cpSync(fileURLToPath(new URL(`../fixtures/${repo}`, import.meta.url)), join(code, repo), { recursive: true });
Object.assign(process.env, {
  PATH: agentPath({ dir }),
  CLAUDE_CONFIG_DIR: dir('config-'),
  ANTHROPIC_BASE_URL: model.url,
  [model.auth === 'bearer' ? 'ANTHROPIC_AUTH_TOKEN' : 'ANTHROPIC_API_KEY']: model.key,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
});
for (const k of ['MODEL', 'DEFAULT_OPUS_MODEL', 'DEFAULT_SONNET_MODEL', 'DEFAULT_HAIKU_MODEL'])
  process.env[`ANTHROPIC_${k}`] = model.model;
const executor = createExecutor({
  snapshots: new Snapshots({ dataDir: dir('s-'), log: () => {} }),
  dataDir: dir('d-'),
  projectsUrl: '',
  agent: 'claude-code',
  run: { direct: { dir: code, line: false, team: { toolsUrl: '', proxy: () => '', hosts: () => [], trust: '' } } },
});

interface Outcome {
  did: string;
  said: string;
  /** The note written for the task. */
  notes: string;
  /**
   * From the start to the first action on a task, or to the end of the answer without one. Work that should be handed
   * out should be handed out right away.
   */
  decidedMs: number;
}

const NAMES: Record<string, (task: unknown) => string> = {
  start_task: () => 'start',
  send_to_task: (task) => `send ${task}`,
  stop_task: (task) => `stop ${task}`,
  answer_task: () => 'answer for them',
};

/** Has the real model do this front desk turn and records what it called. */
async function judge({ resume: _, readOnly: __, ...req }: TurnRequest): Promise<Outcome> {
  const from = Date.now();
  const calls: string[] = [];
  const answers: string[] = [];
  const notes: string[] = [];
  let decidedMs = 0;
  const tools = req.tools?.map((t) => ({
    ...t,
    call: async (input: Parameters<typeof t.call>[0]) => {
      // Looking things up does not count as acting on a task.
      if (t.readOnly) return t.call(input);
      decidedMs ||= Date.now() - from;
      const result = await t.call(input);
      calls.push((NAMES[t.name] ?? String)(input.task));
      if (input.answer) answers.push(String(input.answer));
      if (input.note) notes.push(String(input.note));
      return result;
    },
  }));
  let said = '';
  for await (const e of executor.runTurn({ ...req, ...(tools ? { tools } : {}) })) {
    if (e.type === 'reply') said = e.text.replaceAll('NO_REPLY', '').trim();
    if (e.type === 'ended' && e.outcome === 'error') throw new Error(e.error);
  }
  const did = req.signal?.aborted ? 'timeout' : calls.sort().join('+') || (said ? 'answer' : 'silent');
  const words = [...answers, said].filter(Boolean).join('\n');
  return { did, said: words, notes: notes.join('\n'), decidedMs: decidedMs || Date.now() - from };
}

const questionOf = (q: string, options: string[] = []): Question[] => [
  { question: q, options: options.map((label) => ({ label })), multiSelect: false },
];

async function run(c: FrontCase): Promise<Outcome> {
  const { d, db, executor: fake } = await setup((drivers[0] as (typeof drivers)[0])[1]);
  const { chat = [], tasks = [], topic, now } = c;
  const notice = !('say' in now);
  let left = [...tasks];
  let outcome: Outcome | undefined;
  let failed: Error | undefined;
  let judging = false;
  /** When testing a question or an end, the last task stops only after everything is ready. */
  let release = () => {};
  const ready = new Promise<void>((r) => {
    release = r;
  });
  const front = async (req: TurnRequest) => {
    const start = req.tools?.find((t) => t.name === 'start_task');
    const [next, ...rest] = left;
    if (!judging && next && req.prompt.includes('<message')) {
      left = rest;
      await start?.call({ title: next.title });
    }
    if (!judging) return 'NO_REPLY';
    judging = false;
    outcome = await judge(req).catch((e: Error) => {
      failed = e;
      return undefined;
    });
    return outcome?.said || 'NO_REPLY';
  };
  const work = async (req: TurnRequest) => {
    if (topic && req.prompt.includes(topic.say)) return topic.said;
    const task = tasks.find((t) => req.prompt.includes(t.words));
    if (task?.said) return task.said;
    if (!notice || task !== tasks.at(-1)) await new Promise(() => {});
    await ready;
    return 'asks' in now ? questionOf(now.asks, now.options) : 'ends' in now ? now.ends : '';
  };
  fake.play = (req) => (req.readTools ? front(req) : work(req));
  try {
    for (const [who, text] of chat) await d.say('chat', who, text, false);
    for (const [n, t] of tasks.entries()) {
      await d.say('chat', t.by ?? PM, t.words, true);
      const turns = () => fake.turns.filter((r) => r.end || !r.readTools);
      const working = () => turns().filter((r) => !r.readTools).length > n;
      const told = () =>
        !t.said || turns().some((r) => r.prompt.includes('<task_update>') && r.prompt.includes(t.words));
      await until(`task ${n + 1} is ready`, () => working() && told());
    }
    if (topic) {
      await d.say('task1', topic.by ?? PM, topic.say, true);
      await until('answered in the thread', () => d.brainTexts('task1').some((x) => x.includes(topic.said)));
    }
    if (c.idle) longAgo(db, c.idle);
    judging = true;
    if ('say' in now) await d.say('chat', now.by ?? PM, now.say, true);
    else release();
    await until('the front desk is done', () => !!outcome || !!failed, TURN_MS);
    if (failed || !outcome) throw failed;
    return outcome;
  } finally {
    d.close();
  }
}

const wanted = process.argv.slice(2);
const queue = CASES.filter((c) => !wanted.length || wanted.some((w) => c.kind.includes(w)));
const results: { kind: string; now: string; want: string; ok: boolean; did: string; said: string; ms: number }[] = [];
const worker = async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const { kind, now, want, has, note, noNote } = c;
    const r = await run(c).catch((e: Error) => ({
      did: 'error',
      said: e.message.slice(0, 500),
      notes: '',
      decidedMs: 0,
    }));
    // Handing something out needs a word too: what it understood the job to be.
    const spoke = !!r.said || r.did === 'silent';
    const noted = (!note || note.test(r.notes)) && !noNote?.test(r.notes);
    const ok = want.includes(r.did) && spoke && (!has || has.test(r.said)) && noted;
    const text = 'say' in now ? now.say : 'asks' in now ? now.asks : now.ends;
    results.push({ kind, now: text, want: want.join(' or '), ok, did: r.did, said: r.said, ms: r.decidedMs });
    const line = `${ok ? '✓' : '✗'} [${kind}] ${text}\n    ${r.did}, ${(r.decidedMs / 1000).toFixed(1)} s`;
    console.error(
      ok
        ? line
        : `${line}${spoke ? '' : ', said nothing'}; expected ${want.join(' or ')}${has ? `, containing ${has}` : ''}${note ? `, with a note containing ${note}` : ''}${noNote ? `, with a note without ${noNote}` : ''}\n    ${r.said.slice(0, 300)}${r.notes ? `\n    note: ${r.notes.slice(0, 300)}` : ''}`,
    );
  }
};
await Promise.all(Array.from({ length: PARALLEL }, worker));

const right = results.filter((r) => r.ok).length;
const kinds = Object.entries(Object.groupBy(results, (r) => r.kind));
console.log(`\n${model.model}: ${right}/${results.length} correct`);
for (const [kind, list = []] of kinds) console.log(`  ${kind}: ${list.filter((r) => r.ok).length}/${list.length}`);
const spent = results
  .filter((r) => r.did.includes('start'))
  .map((r) => r.ms)
  .sort((a, b) => a - b);
if (spent.length)
  console.log(
    `Time before starting a task: median ${((spent[spent.length >> 1] ?? 0) / 1000).toFixed(1)} s, longest ${((spent.at(-1) ?? 0) / 1000).toFixed(1)} s`,
  );
console.log(`Timeouts: ${results.filter((r) => r.did === 'timeout').length}`);
if (process.env.TH_REAL_RESULTS)
  appendFileSync(
    process.env.TH_REAL_RESULTS,
    `${JSON.stringify({ at: new Date().toISOString(), model: model.model, results })}\n`,
  );
removeDirs();
rmSync(root, { recursive: true, force: true });
process.exit(right === results.length ? 0 : 1);
