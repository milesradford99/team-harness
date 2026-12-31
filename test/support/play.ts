// npm run demo:play: goes through steps 1 to 9 of the acceptance script automatically and prints each result. Uses the
// mock model by default, for free, in about a minute.
//   npm run demo:play -- [--platform gitlab]        the address form of the code platform; github by default
//   TH_MODEL_KEY=… npm run demo:play -- --real      use a real model, which costs money
//     [--max 90]        the most model requests to send; stops the service at the limit and skips later steps
//     [--only 9]        only this step: 1 (ask why), 3 (fix the bug) or 9 (teaching), to save quota on a rerun
//     [--out file]      append this run's results to this JSONL file
//     Other environment variables are in real-model.ts; when the service needs an HTTP proxy to reach the model, set
//     NODE_USE_ENV_PROXY=1 and HTTPS_PROXY.
//   --chat also prints the whole conversation in the group.
import './demo-language.ts';
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { BrainProcess } from './brain.ts';
import { openDemo, platformOf } from './demo-stage.ts';
import { say } from './demo-words.ts';
import { Script } from './script.ts';
import { PEOPLE } from './stage.ts';

const { values: args } = parseArgs({
  options: {
    platform: { type: 'string', default: 'github' },
    real: { type: 'boolean', default: false },
    max: { type: 'string', default: '90' },
    only: { type: 'string' },
    out: { type: 'string' },
    chat: { type: 'boolean', default: false },
  },
});
const max = Number(args.max);
if (args.only && !['1', '3', '9'].includes(args.only)) throw new Error(say`--only 应为 1、3 或 9。`);
if (!Number.isInteger(max) || max < 1) throw new Error(say`--max 应为正整数。`);
const demo = await openDemo({ real: args.real, platform: platformOf(args.platform) });
const { stage, dataDir, modelUrl, settings, env } = demo;
stage.grant(dataDir);
console.log(say`验收剧本：${demo.model}，代码平台的地址形式是 ${stage.platform}。\n`);
const brain = BrainProcess.start({ dataDir, modelUrl, user: PEOPLE.pm, settings, env });
const script = new Script({
  brain,
  stage,
  dataDir,
  turnMs: args.real ? 10 * 60_000 : 180_000,
  onCheck: ({ step, what, ok, note }) =>
    console.log(`${ok ? '✓' : '✗'} ${say`第 ${step} 步：${what}`}${ok || !note ? '' : `\n${note.slice(-3000)}`}`),
});
const started = Date.now();
// A hard limit: the service is stopped there.
let capped = false;
const guard = setInterval(() => {
  if (!args.real || capped || script.requests() < max) return;
  capped = true;
  brain.kill('SIGKILL');
}, 300);
// When the service stops (at the limit, or by crashing), the current step is no longer waited for.
const finished = await Promise.race([
  script.run(args.only ? Number(args.only) : undefined).then(() => true),
  brain.exited.then(() => false),
]);
clearInterval(guard);
brain.kill('SIGTERM');
await brain.exited;

const used = script.usage();
const sum = (k: 'input' | 'output' | 'cacheRead') => used.reduce((n, r) => n + r[k], 0);
const failed = script.checks.filter((c) => !c.ok);
const result = {
  at: new Date().toISOString(),
  model: demo.model,
  platform: stage.platform,
  ok: finished && failed.length === 0,
  finished,
  minutes: +((Date.now() - started) / 60_000).toFixed(1),
  usage: {
    requests: used.length,
    input: sum('input'),
    cacheRead: sum('cacheRead'),
    output: sum('output'),
    servedModels: [...new Set(used.map((r) => r.servedModel))],
  },
  costs: script.costs,
  checks: script.checks,
  chat: brain.output,
};
if (args.chat) console.log(`\n${brain.output}`);
console.log(
  `\n${say`${script.checks.length} 项检查，${failed.length ? say`${failed.length} 项没过` : say`全部通过`}。用时 ${result.minutes} 分钟，模型请求 ${used.length} 次。`}${finished ? '' : say`没有走完：${capped ? say`到了上限` : say`服务退出了`}。`}`,
);
if (args.out) appendFileSync(args.out, `${JSON.stringify(result)}\n`);
await demo.close();
process.exit(result.ok ? 0 : 1);
