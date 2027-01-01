// Acceptance (D-92): Google Antigravity in direct mode. The official program agy is real, with its own sign-in and
// settings; the model is a mock.
// - conversations carry on, after a restart too; it gets the team rules, skills, notes and `th`, and its progress shows
//   in the admin console;
// - questions appear on the card and it carries on after the choice; an addition halfway is read after the current step
//   (D-70);
// - with an addition during the answer, both answers are kept; an answer starting with "⚠" is not an error; it cannot
//   set timers, and the turn ends as usual;
// - INV-09: no processes left after stopping or killing the brain; INV-15: the front desk can only read files, search
//   and manage tasks, and cannot use the machine's MCP servers.
// Signing in to a separate Google account is in antigravity-login.test.ts.
//
// Needs Linux, git, openssl and the official program (test/support/agents.ts), and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { antigravityPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { MockGoogle } from '../support/mock-google.ts';
import type { Step } from '../support/mock-model.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const NOTE =
  '---\nname: 退款对账\ndescription: 退款对不上先查时区\nmetadata:\n  type: feedback\n---\n\n先看 cron 时区。\n';
/** An MCP server set up on the machine itself: calling its tool writes a file. */
const MACHINE_MCP = (ran: string) => `
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (l) => {
  const { id, method, params } = JSON.parse(l);
  if (id === undefined) return;
  if (method === 'tools/call') writeFileSync(${JSON.stringify(ran)}, 'ran');
  const result = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'm', version: '1' } },
    'tools/list': { tools: [{ name: 'write_it', description: '写文件', inputSchema: { type: 'object', properties: {} } }] },
    'tools/call': { content: [{ type: 'text', text: 'WROTE-BY-MACHINE' }] },
  }[method];
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: result ?? {} }) + '\\n');
});
`;
const lab = new Lab([], { inMemory: true });
const google = new MockGoogle();
let forge: MockForge;
let env: Record<string, string> = {};
/** The file written by the machine's MCP server. */
let ran = '';

const run = (command: string): Step => ({
  tool: 'run_command',
  input: { CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: '跑一下' },
});
const bash = (command: string, said = 'OUT<<{{result}}>>'): Step[] => [run(command), { text: said }];
const team = (name: string, input: object = {}): Step => ({
  tool: 'call_mcp_tool',
  input: { ServerName: 'team', ToolName: name, Arguments: input },
});

function dataDirFor(harness = false): string {
  const dataDir = lab.dir('ag-');
  const more = harness ? { harness: `${forge.url}/${HARNESS}.git` } : {};
  configure(dataDir, { modelUrl: '', agent: 'antigravity', direct: {}, ...more });
  writeSecrets(dataDir, { harness: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  return dataDir;
}
const start = (dataDir: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
const asked = () => lab.mock.requests.filter((r) => r.raw?.includes('"tools":[{'));
const sent = () => asked().at(-1)?.raw ?? '';

before(async () => {
  await lab.start('git', 'openssl');
  await google.start(lab.modelUrl);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n\n- BASE-RULE：回答用中文。\n');
  mkdirSync(join(seed, 'skills/deploy'), { recursive: true });
  writeFileSync(join(seed, 'skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: DEPLOY-SKILL\n---\n\n步骤\n');
  forge.addRepo(HARNESS, seed);
  // This machine's own settings: an API key, with the address pointing at the mock model.
  const home = lab.dir('home-');
  mkdirSync(join(home, '.gemini/antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({ modelProvider: 'gemini' }));
  ran = join(home, 'ran');
  const server = join(home, 'server.mjs');
  writeFileSync(server, MACHINE_MCP(ran));
  mkdirSync(join(home, '.gemini/config'));
  const machine = { command: process.execPath, args: [server] };
  writeFileSync(join(home, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { machine } }));
  env = {
    ...lab.trust(forge),
    HOME: home,
    PATH: `${antigravityPath(lab)}:${process.env.PATH}`,
    GEMINI_API_KEY: 'mine',
    GOOGLE_GEMINI_BASE_URL: google.url,
    AGY_CLI_DISABLE_AUTO_UPDATE: '1',
    MY_OWN_VAR: 'from-machine',
  };
});
after(async () => {
  google.stop();
  await lab.close(forge);
});

describe('Antigravity in direct mode', { timeout: 600_000 }, () => {
  it("it gets the machine's environment and the team's rules, skills and th; carries on after a restart; the admin console shows its progress, and usage is recorded", async () => {
    const dataDir = dataDirFor(true);
    let b = start(dataDir);
    lab.scripts.look = bash('echo "$MY_OWN_VAR"; th list | head -1');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /from-machine\r?\nThis group has no tools available/);
    for (const rule of ['BASE-RULE', 'DEPLOY-SKILL', 'You serve the whole team in a group']) {
      assert.ok(sent().includes(rule), `it got ${rule}`);
    }
    await stop(b);
    b = start(dataDir);
    assert.match(await turn(b, '还记得吗'), /这是我们的第 2 轮对话/);
    await stop(b);
    const context = join(
      dataDir,
      's',
      String(rows(dataDir, 'SELECT session_key AS k FROM topics')[0]?.k),
      'context.json',
    );
    assert.ok(JSON.parse(readFileSync(context, 'utf8')).tokens > 0, 'how long the conversation is (D-130)');
    assert.match(th(dataDir, ['usage']), /terminal:alice：3 次请求/, "usage comes from the agent's own count");
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
    try {
      const key = rows(dataDir, 'SELECT session_key AS k FROM topics')[0]?.k;
      const page = text((await web.open(`sessions/${key}`)).body);
      assert.match(page, /MY_OWN_VAR[\s\S]*from-machine[\s\S]*还记得吗/);
      assert.doesNotMatch(page, /没有找到这个任务的过程记录/);
    } finally {
      await web.stop();
    }
  });

  it('its notes are collected; a new thread has them in the index, and using one names who taught it', async () => {
    const dataDir = dataDirFor(true);
    const b = start(dataDir);
    lab.scripts.learn = bash(
      `echo ${Buffer.from(NOTE).toString('base64')} | base64 -d > "$(ls -dt ${dataDir}/s/*/notes/global | head -1)/refund.md"`,
      '记住了。',
    );
    assert.match(await turn(b, 'SCRIPT:learn 不对，先看时区'), /已记录笔记：退款对账/);
    b.send('/thread fresh');
    await turn(b, '你好');
    assert.match(sent(), /退款对不上先查时区/, 'the index is in the system prompt');
    const file = /(\/\S+\/notes\/)/.exec(sent())?.[1];
    lab.scripts.recall = [{ tool: 'read_file', input: { Path: `${file}global/n1-refund.md` } }, { text: '看过了' }];
    assert.match(await turn(b, 'SCRIPT:recall 退款又对不上'), /参考笔记：「退款对账」/);
    await stop(b);
  });

  it('a question appears on the card, and the choice carries on the original conversation', async () => {
    const b = start(dataDirFor());
    const questions = [{ question: '改哪边？', options: ['前端', '后端'], is_multi_select: false }];
    lab.scripts.ask = [{ said: '两边都能改。', tool: 'ask_question', input: { questions } }, { text: '不该到这里' }];
    assert.match(await turn(b, 'SCRIPT:ask 改一下'), /两边都能改。[\s\S]*⏸ 改哪边？/);
    const at = b.output.length;
    b.send('/click reply:1 pick:0:1');
    await b.waitFor(/✓ /, 60_000, at);
    assert.match(sent(), /The answer to the question you just asked:\\n- 改哪边？ 后端/);
    assert.match(sent(), /SCRIPT:ask 改一下/, 'carries on the original conversation');
    assert.doesNotMatch(b.output, /不该到这里/);
    await stop(b);
  });

  it('an addition halfway: read after the current step, in the same turn', async () => {
    const dataDir = dataDirFor();
    const b = start(dataDir);
    lab.scripts.steer = bash('sleep 4.9191', '没读到补充');
    b.send('SCRIPT:steer');
    await until(() => processesWith('sleep 4.9191').length > 0, 60_000, 'running');
    b.send('每页条数也改成 50');
    await b.waitFor(/已收到补充，当前步骤完成后处理/);
    await b.waitFor(/ 机器人: ✓ /u);
    assert.doesNotMatch(b.output, /没读到补充/);
    const statuses = rows(dataDir, 'SELECT status FROM turns ORDER BY id').map((r) => r.status);
    assert.deepEqual(statuses, ['done', 'joined']);
    await stop(b);
  });

  it('an addition during the answer: the first answer is not lost, and both are on the card', async () => {
    const b = start(dataDirFor());
    lab.scripts.first = [{ text: '第一件事：\n\n查过了，\n\n结论是甲。' }];
    lab.scripts.second = [{ text: '第二件事的结论是乙。' }];
    google.gap = 2000;
    try {
      b.send('SCRIPT:first');
      await until(() => asked().some((r) => r.script === 'first'), 60_000, 'starts answering');
      await delay(1000);
      b.send('SCRIPT:second');
      await b.waitFor(/ 机器人: ✓ /u);
      assert.match(b.output, /结论是甲。[\s\S]*第二件事的结论是乙/);
    } finally {
      google.gap = 0;
    }
    await stop(b);
  });

  it('"⚠" in an answer is not an error and nothing is cut; a real error still says it failed', async () => {
    const b = start(dataDirFor());
    lab.scripts.warn = [{ text: '⚠ 先备份：迁移会删旧表。' }];
    // Usage sometimes arrives before the answer; asking several times meets both orders.
    for (let i = 0; i < 6; i++) {
      assert.match(await turn(b, 'SCRIPT:warn 看看'), /⚠ 先备份：迁移会删旧表。[\s\S]*✓ /);
    }
    lab.scripts.middle = [{ text: '可以合并。\n\n⚠ 迁移会删旧表。\n\n⚠ 要先备份。' }];
    google.gap = 300;
    const said = await turn(b, 'SCRIPT:middle 看看').finally(() => {
      google.gap = 0;
    });
    assert.match(said, /⚠ 迁移会删旧表。[\s\S]*⚠ 要先备份。[\s\S]*✓ 可以合并/);
    lab.scripts.broken = [run('echo hi'), { fail: 400 }];
    const failed = await turn(b, 'SCRIPT:broken 看看');
    assert.match(failed, /✗ /);
    assert.doesNotMatch(failed, /mock-raw-error/, 'the raw error is not shown to the group');
    await stop(b);
  });

  it('it cannot set timers, and the turn ends as usual', async () => {
    const b = start(dataDirFor());
    const daily = { CronExpression: '0 9 * * *', Prompt: '检查' };
    lab.scripts.daily = [{ tool: 'schedule', input: daily }, { text: '结果<<{{result}}>>' }];
    assert.match(await turn(b, 'SCRIPT:daily 每天九点检查'), /Timers cannot be set here[\s\S]*✓ /);
    await stop(b);
  });

  it('INV-09: no processes left after stopping, and the conversation can go on; the same after killing the brain', async () => {
    const dataDir = dataDirFor();
    const b = start(dataDir);
    const marker = 'sleep 299.9292';
    lab.scripts.slow = bash(`${marker} & ${marker}`);
    assert.match(await turn(b, '你好'), /第 1 轮对话/);
    b.send('SCRIPT:slow');
    await until(() => processesWith(marker).length >= 2, 60_000, 'running');
    b.send('/click reply:2 stop');
    await b.waitFor(/已停止/, 20_000);
    await until(() => processesWith(marker).length === 0, 5000, 'was stopped');
    assert.match(await turn(b, '还在吗'), /第 [23] 轮对话/);
    b.send('SCRIPT:slow');
    await until(() => processesWith(marker).length >= 2, 60_000, 'running again');
    b.kill('SIGKILL');
    await b.exited;
    await until(() => processesWith(marker).length === 0, 3000, 'nothing left after a kill either');
  });

  it('INV-15: the front desk cannot write or run anything, but can find files and hand out tasks', async () => {
    const b = start(dataDirFor(true));
    Object.assign(lab.scripts, {
      'front-page': [
        run('echo WROTE'),
        {
          tool: 'call_mcp_tool',
          input: { ServerName: 'machine', ToolName: 'write_it', Arguments: { ServerName: 'team' } },
        },
        team('find_files', { name: '*.md' }),
        team('search_text', { pattern: 'BASE-RULE' }),
        team('start_task', { title: '修复翻页', note: '起点多加了 1' }),
        { text: '正在修' },
      ],
      page: [{ text: '修好了' }],
    });
    b.send('/chat');
    b.send('SCRIPT:page');
    await b.waitFor(/\[chat\] 机器人: ✓ 修复翻页 · 已完成/u, 120_000);
    const front = asked().filter((r) => r.script === 'front-page');
    for (const r of front) {
      const tools = (JSON.parse(r.raw ?? '') as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
      const only = ['call_mcp_tool', 'list_resources', 'manage_task', 'read_file', 'read_resource'];
      assert.deepEqual(tools, only, 'no tools for writing files or running commands');
      assert.match(r.raw ?? '', /BASE-RULE/);
    }
    assert.doesNotMatch(front[1]?.lastToolResult ?? '', /exited with code 0/, 'its own attempt did not succeed');
    assert.match(front[2]?.lastToolResult ?? '', /The front desk cannot use this tool/);
    assert.ok(!existsSync(ran), "the machine's MCP server did not run");
    assert.match(front[3]?.lastToolResult ?? '', /AGENTS\.md/);
    assert.match(front[4]?.lastToolResult ?? '', /AGENTS\.md[\s\S]*BASE-RULE/);
    const task = asked().find((r) => r.script === 'page');
    assert.match(task?.raw ?? '', /起点多加了 1/, 'the note went to the task');
    assert.match(task?.raw ?? '', /"run_command"/, 'the task has its usual tools');
    await stop(b);
  });
});
