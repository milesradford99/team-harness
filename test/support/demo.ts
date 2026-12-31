// npm run demo: walk through the acceptance script yourself. The three sample repositories, the code platform and the
// operations platform are all mocked on this machine and deleted on exit.
//   npm run demo                                 play the people in the terminal with a mock model, for free
//   npm run demo -- --feishu cli_your_App_ID     in the real Feishu; one person is enough (demo-feishu.ts)
//   TH_MODEL_KEY=… npm run demo -- --real        use a real model, which costs money; can be combined with --feishu
//   --platform gitlab                            the address form of the code platform; github by default
//   --feishu-domain https://open.larksuite.com   the open platform address of Lark or a private deployment
// The mock model understands only the words in the script; to anything else it answers "This is turn N of our
// conversation", which shows whether the session carried on.
// To avoid walking through it yourself: npm run demo:play does it all and checks every item.
import './demo-language.ts';
import { type ChildProcess, spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { CLI, configure, NODE_ARGS } from './brain.ts';
import { guideFeishu } from './demo-feishu.ts';
import { openDemo, platformOf } from './demo-stage.ts';
import { say } from './demo-words.ts';
import * as lines from './script-lines.ts';
import { GROUPS, PEOPLE } from './stage.ts';

const { values: args } = parseArgs({
  options: {
    feishu: { type: 'string' },
    'feishu-domain': { type: 'string' },
    real: { type: 'boolean', default: false },
    platform: { type: 'string', default: 'github' },
  },
});
const demo = await openDemo({ real: args.real, platform: platformOf(args.platform) });
const { stage, dataDir } = demo;

const as = (who: string, text: string) => [`/as ${who}`, text];
/** A continued line of the same step, indented to match. */
const INDENT = '        ';
const LINES: [string, string[]][] = [
  [say`第 1、2 步：QA 报问题，产品问原因`, lines.whyLines()],
  [say`第 3 步：开发让它修，回复里有 PR`, as(PEOPLE.dev, lines.ASK_FIX)],
  [say`第 4 步：产品没有写权限，${PEOPLE.lead} 收到审批单`, as(PEOPLE.pm, lines.ASK_PUSH)],
  [INDENT + say`负责人拒绝，照审批单最后一行点`, [`/as ${PEOPLE.lead}`, `/click <${say`审批单号`}> reject`]],
  [
    say`第 5 步：支付群里报跨仓库的问题，两个仓库各一个 PR`,
    [`/group ${GROUPS.payments}`, ...lines.discuss(lines.PAY_DISCUSSION, PEOPLE.dev, lines.ASK_PAY)],
  ],
  [say`第 6 步：同样的请求再来一次`, [`/group ${GROUPS.orders}`, ...as(PEOPLE.pm, lines.ASK_PUSH_AGAIN)]],
  [INDENT + say`这次批准，它自动接着做完`, [`/as ${PEOPLE.lead}`, `/click <${say`审批单号`}> once`]],
  [INDENT + say`产品再推，又要审批`, as(PEOPLE.pm, lines.ASK_PUSH_MORE)],
  [say`第 7 步：在订单群打听支付群的事，看不到`, ['/thread curious', ...as(PEOPLE.dev, lines.ASK_OTHER_GROUP)]],
  [say`第 9 步：教它一条经验`, ['/thread finance', lines.NOTES.ask, ...as(PEOPLE.dev, lines.NOTES.teach)]],
  [INDENT + say`换个话题、换个人，直接答对并署名`, ['/thread finance-2', ...as(PEOPLE.pm, lines.NOTES.similar)]],
  [INDENT + say`写成团队规则，附上对比`, ['/thread finance', ...as(PEOPLE.dev, lines.NOTES.rule)]],
];
const audit = say`第 8 步：另开一个终端看审计和用量\n  npm run th -- web --data-dir ${dataDir}`;

const start = (args: string[], stdin: 'inherit' | 'ignore'): ChildProcess =>
  spawn(process.execPath, [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, ...args], {
    stdio: [stdin, 'inherit', 'inherit'],
    env: { ...process.env, ...demo.env },
  });

let brain: ChildProcess;
try {
  if (args.feishu) {
    const domain = args['feishu-domain'];
    const feishu = { appId: args.feishu, ...(domain ? { domain } : {}) };
    brain = await guideFeishu({ demo, feishu, audit, start: () => start([], 'ignore') });
  } else {
    stage.grant(dataDir);
    configure(dataDir, { modelUrl: demo.modelUrl, ...demo.settings });
    console.log(say`${demo.model}，代码平台的地址形式是 ${stage.platform}。逐行输入：\n`);
    for (const [title, typed] of LINES) console.log(`${title}\n${typed.map((l) => `  ${l}`).join('\n')}`);
    console.log(
      `${audit}\n\n${say`/as 切换发言人，/thread 切换话题，/group 切换群，/say 发一条不 @ 机器人的消息。Ctrl-D 退出。`}\n`,
    );
    brain = start(['--as', PEOPLE.pm], 'inherit');
  }
} catch (e) {
  await demo.close();
  throw e;
}
process.on('SIGINT', () => brain.kill('SIGINT'));
process.on('SIGTERM', () => brain.kill('SIGTERM'));
brain.on('exit', async (code) => {
  await demo.close();
  process.exit(code ?? 1);
});
