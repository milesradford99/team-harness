// Acceptance (D-63): direct mode. The real Claude Code and Pi with the sign-in and settings of "this machine", without
// a sandbox or gateway; the model is a mock.
// - --direct installs from the web page; a sandbox-mode data directory is switched on the page (mode-switch.test.ts),
//   and it warns when the same account has another one;
// - only people on the list can use it (INV-12), and it still does not answer in groups with outsiders (INV-04, see
//   policy.test.ts);
// - the machine's own rules and environment variables are there, and so are the team's rules, skills and notes, with no
//   extra files in the working directory;
// - when the agent asks, the options are on the card, only the person who asked can choose, and it carries on
//   afterwards;
// - no processes are left after stopping or killing the brain (INV-09); taking over means carrying on in a terminal.
//
// Needs Linux, git and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { Settings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const NOTE =
  '---\nname: 退款对账\ndescription: 退款对不上先查时区\nmetadata:\n  type: feedback\n---\n\n先看 cron 时区。\n';
const lab = new Lab([], { inMemory: true });
let forge: MockForge;
let env: Record<string, string> = {};
let work = '';

/** The data directory of a configured direct-mode brain, with alice on the list. */
function dataDirFor(o: Partial<Settings> = {}): string {
  const dataDir = lab.dir('dm-');
  configure(dataDir, { modelUrl: '', direct: { dir: work }, harness: `${forge.url}/${HARNESS}.git`, ...o });
  writeSecrets(dataDir, { harness: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  return dataDir;
}
const start = (dataDir: string, user = 'alice') => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', user];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const cli = (words: string[]) => BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...words], env);
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
const sent = () => lab.mock.requests.findLast((r) => r.raw?.includes('"tools":[{'))?.raw ?? '';

before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n\n- BASE-RULE：回答用中文。\n');
  mkdirSync(join(seed, 'skills/deploy'), { recursive: true });
  writeFileSync(join(seed, 'skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: DEPLOY-SKILL\n---\n\n步骤\n');
  forge.addRepo(HARNESS, seed);

  // This machine: its own HOME, with its own Claude Code rules and Pi model configuration.
  const home = lab.dir('home-');
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude/CLAUDE.md'), 'MACHINE-RULE\n');
  // env in the settings overrides the process's environment variables, so turning off telemetry and reporting must go
  // through the settings as well.
  writeFileSync(
    join(home, '.claude/settings.json'),
    JSON.stringify({
      env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '', DISABLE_TELEMETRY: '', DISABLE_ERROR_REPORTING: '' },
    }),
  );
  mkdirSync(join(home, '.pi/agent'), { recursive: true });
  const provider = { baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine', models: [{ id: 'm' }] };
  writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine: provider } }));
  const defaults = { defaultProvider: 'mine', defaultModel: 'm' };
  writeFileSync(join(home, '.pi/agent/settings.json'), JSON.stringify(defaults));
  work = lab.dir('work-');
  writeFileSync(join(work, 'CLAUDE.md'), 'PROJECT-RULE\n');
  writeFileSync(join(work, 'AGENTS.md'), 'PROJECT-RULE\n');
  env = {
    ...lab.trust(forge),
    HOME: home,
    PATH: agentPath(lab),
    ANTHROPIC_BASE_URL: lab.modelUrl,
    ANTHROPIC_API_KEY: 'mine',
    MY_OWN_VAR: 'from-machine',
  };
  Object.assign(lab.scripts, {
    // Telemetry, error reports, surveys and automatic updates are all off, and the machine's settings cannot turn them
    // back on.
    look: bash(
      `echo "$PWD $MY_OWN_VAR \${HTTPS_PROXY:-没有代理} $CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC$DISABLE_TELEMETRY$DISABLE_ERROR_REPORTING$DISABLE_AUTOUPDATER$CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY$DISABLE_FEEDBACK_COMMAND$DISABLE_BUG_COMMAND"`,
    ),
    learn: bash(
      `echo ${Buffer.from(NOTE).toString('base64')} | base64 -d > "$(ls -dt ${lab.dir('x-')}/../dm-*/s/*/notes/global | head -1)/refund.md"`,
      '记住了。',
    ),
    // Asks after working without a word; the question waits for its answer.
    mute: [
      { tool: 'Bash', input: { command: 'true', description: '改好起点' } },
      { tool: 'AskUserQuestion', input: RELEASE },
      { text: '起点已改好，还没有发布。' },
    ],
    ask: [
      {
        said: '两边都能改：后端改一处，前端要改三处。',
        tool: 'AskUserQuestion',
        input: {
          questions: [
            {
              question: '改哪边？',
              header: '范围',
              multiSelect: false,
              options: [
                { label: '前端', description: '只改页面' },
                { label: '后端', description: '改接口' },
              ],
            },
            {
              question: '要不要测试？',
              header: '测试',
              multiSelect: false,
              options: [
                { label: '要', description: '' },
                { label: '不要', description: '' },
              ],
            },
          ],
        },
      },
      { text: '不该到这里' },
    ],
    'front-day1': [{ text: '昨天说的' }],
    'front-day2': [{ text: '今天说的' }],
    slow: bash('sleep 299.8181 & sleep 299.8181'),
    'slow-pi': [{ tool: 'bash', input: { command: 'sleep 299.8282 & sleep 299.8282' } }, { text: '完' }],
  });
});

after(() => lab.close(forge));

const RELEASE = {
  questions: [
    {
      question: '现在发布吗？',
      header: '发布',
      multiSelect: false,
      options: [
        { label: '发布', description: '马上' },
        { label: '先不发', description: '再看看' },
      ],
    },
  ],
};

describe('direct mode', { timeout: 600_000 }, () => {
  it("--direct opens the web page: asks for no key, really has the machine's claude answer; the same steps as sandbox mode, and the code platform can use the machine's git sign-in; no approvals in the admin console", async () => {
    const dir = join(lab.dir('new-'), 'fresh');
    const args = [...NODE_ARGS, CLI, '--direct', '--dir', work, '--data-dir', dir];
    const web = await WebClient.start(process.execPath, args, env);
    try {
      const page = text((await web.open('')).body);
      assert.match(page, /第 2 步，共 4 步：模型[\s\S]*没有沙箱和审批/);
      assert.match(text((await web.press('direct-save', { agent: 'claude-code', dir: work })).body), /智能体验证通过/);
      await web.press('terminal');
      assert.equal(web.at, 'guide/start');
      const own = `guide/code?on=github&by=machine&host=${forge.host}`;
      assert.match(text((await web.open('guide/code')).body), /没有审批[\s\S]*使用本机的 git 登录/);
      await web.open(own);
      const repos = { on: 'github', host: forge.host, repos: 'acme/order-service', sensitive: '' };
      const without = text((await web.press('code-own', repos)).body);
      assert.match(without, /无法使用本机的 git 登录读取 acme\/order-service/, 'says so right away when not signed in');
      const login = `https://x-access-token:${SECRET}@${forge.host}\n`;
      writeFileSync(join(env.HOME ?? '', '.git-credentials'), login);
      const config = `[credential]\n helper = store\n[http]\n sslCAInfo = ${forge.caFile}\n`;
      writeFileSync(join(env.HOME ?? '', '.gitconfig'), config);
      assert.match(text((await web.press('code-own', repos)).body), /已接入 GitHub 的 1 个仓库/);
      assert.equal(web.at, 'guide/start');
      const home = await web.press('finish');
      assert.match(home.body, /href="sessions"/);
      assert.match(home.body, /href="connections"/);
      assert.doesNotMatch(home.body, /href="approvals"/);
      assert.match(text((await web.open('repos')).body), /acme\/order-service[\s\S]*全部已授权成员[\s\S]*全部群组/);
      await web.press('user', { who: 'terminal:pm-bob', on: '1' });
      const bob = text((await web.open('people/terminal%3Apm-bob')).body);
      assert.match(bob, /已授权[\s\S]*取消授权[\s\S]*设为管理员/, 'being authorized to use it is not being an admin');
    } finally {
      await web.stop();
    }
    const doctor = await cli(['doctor', '--data-dir', dir]);
    assert.match(doctor.stdout, /✓ 管理员：terminal:/);
    assert.match(doctor.stdout, /✓ github 连接正常，1 个仓库使用本机的 git 登录/);
    assert.match(doctor.stdout, /✓ 已授权使用：terminal:pm-bob/);
    assert.doesNotMatch(th(dir, ['admin']), /pm-bob/);
  });

  for (const agent of ['claude-code', 'pi'] as const) {
    it(`${agent}: after the main chat got a new session, the admin console still shows the earlier progress; the machine's own records are untouched`, async () => {
      const dataDir = dataDirFor({ agent });
      const b = start(dataDir);
      b.send('/chat');
      await turn(b, 'SCRIPT:day1 昨天的事');
      const own = join(env.HOME ?? '', agent === 'pi' ? '.pi/agent/sessions' : '.claude/projects');
      const files = readdirSync(own, { recursive: true }).map(String);
      const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
      db.exec("UPDATE topics SET renewed_at = '2020-01-01T00:00:00.000Z'");
      db.close();
      await turn(b, 'SCRIPT:day2 今天的事');
      const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
      try {
        const key = rows(dataDir, 'SELECT session_key AS k FROM topics')[0]?.k;
        const page = text((await web.open(`sessions/${key}`)).body);
        assert.match(page, /昨天的事.*昨天说的.*SCRIPT:day2 今天的事.*今天说的/);
        assert.doesNotMatch(page, /没有找到这个任务的过程记录/);
      } finally {
        await web.stop();
      }
      const now = readdirSync(own, { recursive: true }).map(String);
      assert.deepEqual(
        files.filter((f) => !now.includes(f)),
        [],
      );
      await stop(b);
    });
  }

  it('INV-01: separate from a sandbox-mode brain: the command line cannot change it in place; with a sandbox-mode data directory under the same account it starts as usual and states the cost', async () => {
    const sandboxed = lab.dir('sb-');
    configure(sandboxed, { modelUrl: lab.modelUrl });
    const init = await cli(['--direct', '--data-dir', sandboxed]);
    assert.equal(init.status, 1);
    assert.match(init.stderr, /已用于沙箱模式。请运行 team-harness 打开管理后台/);

    const main = lab.dir('main-');
    configure(main, { modelUrl: lab.modelUrl });
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDirFor(), '--as', 'alice'];
    const c = lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, TH_DATA_DIR: main }));
    assert.match(await turn(c, 'SCRIPT:look'), /from-machine/);
    assert.match(c.errors, /已有沙箱模式的数据目录.*能够读取其中的凭据/);
    await stop(c);
    assert.throws(() => th(dataDirFor(), ['open', 'terminal:main']), /直连模式不需要启用群组和授予写入权限/);
  });

  it("INV-12: someone not authorized cannot use it; once an admin clicks Authorize on the private card, the question carries on; the machine's rules and environment are there, and the team's too", async () => {
    const dataDir = dataDirFor();
    const b = start(dataDir, 'pm-bob');
    const from = b.output.length;
    b.send('你好');
    await b.waitFor(/机器人: ⏸ 等待管理员授权/, 30_000, from);
    await b.waitFor(/^\[私聊 alice\] .*pm-bob 申请使用机器人/, 30_000, from);
    b.send('/click use:terminal:pm-bob allow');
    await b.waitFor(/提示（给 pm-bob）: 未生效：仅管理员可以授权/, 30_000, from);
    assert.equal(lab.mock.requests.filter((r) => r.raw?.includes('你好')).length, 0, 'the model was not asked');
    b.send('/as alice');
    b.send('/click use:terminal:pm-bob allow');
    await b.waitFor(/收到「.*你好」/, 60_000, from);
    assert.deepEqual(th(dataDir, ['admin']).trim(), 'terminal:alice', 'can use it, but is not an admin');
    b.send('/as pm-bob');

    const said = await turn(b, 'SCRIPT:look');
    assert.match(said, new RegExp(`OUT<<${work} from-machine 没有代理 1111111>>`));
    for (const rule of [
      'MACHINE-RULE',
      'PROJECT-RULE',
      'BASE-RULE',
      'DEPLOY-SKILL',
      'You serve the whole team in a group',
    ]) {
      assert.ok(sent().includes(rule), `it got ${rule}`);
    }
    assert.deepEqual(readdirSync(work).sort(), ['AGENTS.md', 'CLAUDE.md'], 'no extra files in the working directory');
    await stop(b);
    assert.match(th(dataDir, ['usage']), /terminal:pm-bob：3 次请求/, "usage comes from the agent's own count");
    const again = start(dataDir, 'pm-bob');
    assert.match(await turn(again, '还记得吗'), /这是我们的第 3 轮对话/);
    await stop(again);
  });

  it('INV-03: when the agent asks, the options are on the card and only the person who asked can choose; after all are chosen it carries on the original conversation', async () => {
    const b = start(dataDirFor());
    const from = b.output.length;
    const asked = await turn(b, 'SCRIPT:ask 改一下');
    assert.match(asked, /两边都能改：后端改一处，前端要改三处。[\s\S]*⏸ 需要确认 2 个问题/, 'the answer comes with it');
    b.send('/as pm-bob');
    b.send('/click reply:1 submit q0=1 q1=0');
    await b.waitFor(/提示（给 pm-bob）: 仅 alice 可以回答/, 10_000, from);
    b.send('/as alice');
    b.send('/click reply:1 submit q0=1');
    await b.waitFor(/请先回答全部问题再提交/, 10_000, from);
    const at = b.output.length;
    b.send('/click reply:1 submit q0=1 q1=0');
    await b.waitFor(/✓ /, 60_000, at);
    assert.match(b.output.slice(at), /alice 回答了：后端；要。/);
    assert.match(sent(), /The answer to the questions you just asked:\\n- 改哪边？ 后端\\n- 要不要测试？ 要/);
    assert.match(sent(), /SCRIPT:ask 改一下/, 'carries on the original conversation');
    b.send('/click reply:1 submit q0=0 q1=0');
    await b.waitFor(/该问题已回答/, 10_000, at);
    // It worked and asks without having written an answer: the question waits for it, and the card has both (D-132).
    const waited = await turn(b, 'SCRIPT:mute 改一下起点');
    assert.match(waited, /起点已改好，还没有发布。[\s\S]*现在发布吗？/);
    assert.match(sent(), /will appear below your final answer/);
    await stop(b);
  });

  it("without a chosen directory: for a repository fetched into the thread's own directory, its AGENTS.md reaches the agent too", async () => {
    const dataDir = dataDirFor({ direct: {} });
    const b = start(dataDir);
    lab.scripts.clone = bash('mkdir shop && echo SHOP-RULE > shop/AGENTS.md && echo 1 > shop/a.txt && pwd');
    const ws = /OUT<<(.*)>>/.exec(await turn(b, 'SCRIPT:clone x'))?.[1] ?? '';
    assert.match(sent(), /BASE-RULE/);
    lab.scripts.open = [{ tool: 'Read', input: { file_path: join(ws, 'shop/a.txt') } }, { text: '看完了' }];
    await turn(b, 'SCRIPT:open x');
    assert.match(sent(), /SHOP-RULE\\n/, "the file's content, not the words of the command");
    await stop(b);
  });

  for (const [agent, script, marker] of [
    ['claude-code', 'slow', 'sleep 299.8181'],
    ['pi', 'slow-pi', 'sleep 299.8282'],
  ] as const) {
    it(`INV-09: ${agent} leaves no processes after stopping, and the conversation can go on; the same after killing the brain`, async () => {
      const dataDir = dataDirFor({ agent });
      const b = start(dataDir);
      assert.match(await turn(b, '你好'), /第 1 轮对话/);
      b.send(`SCRIPT:${script}`);
      await until(() => processesWith(marker).length >= 2, 60_000, 'running');
      const id = rows(dataDir, 'SELECT max(id) AS id FROM turns')[0]?.id;
      b.send(`/click reply:${id} stop`);
      await b.waitFor(/已停止/, 20_000);
      await until(() => processesWith(marker).length === 0, 5000, 'was stopped');
      assert.match(await turn(b, '还在吗'), /第 [23] 轮对话/);
      b.send(`SCRIPT:${script}`);
      await until(() => processesWith(marker).length >= 2, 60_000, 'running again');
      b.kill('SIGKILL');
      await b.exited;
      await until(() => processesWith(marker).length === 0, 3000, 'nothing left after a kill either');
    });
  }

  it('notes are collected as usual; taking over means carrying on the same conversation in a terminal, and it is picked up afterwards', async () => {
    const dataDir = dataDirFor();
    const b = start(dataDir);
    assert.match(await turn(b, 'SCRIPT:learn 不对，先看时区'), /已记录笔记：退款对账/);
    b.send('/thread hand');
    await turn(b, '先看看');
    const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
    const args = [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir];
    const t = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    const command = await t.waitFor(/claude --resume/);
    assert.match(command, new RegExp(`cd '${work}'`));
    const p = await BrainProcess.command('bash', ['-c', `${command.trim()} -p 人工做的事`], env);
    assert.match(p.stdout, /第 2 轮对话/, p.stderr);
    t.send('');
    await t.waitFor(/会话已交还/);
    assert.match(await turn(b, '接着做'), /第 3 轮对话/);
    await stop(b);
  });
});
