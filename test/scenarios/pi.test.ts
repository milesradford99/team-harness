// Acceptance (D-63): with Pi in sandbox mode, everything the team's brain can do is still there. Pi is real; the model
// and code platform are mocks.
// - talks and carries on after a restart; after switching back to Claude Code, says that the conversation cannot be
//   carried on;
// - it gets the team rules, skills and notes, its own notes are collected, and answers name the teacher;
// - without permission it cannot push and knows why, and runs again after approval (INV-08); it never holds the
//   credential (INV-01); it can be stopped (INV-09).
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { accessConfig, Lab, rows, setupAccess, TURN_END, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const REPO = 'acme/order-service';
const HARNESS = 'acme/harness';
const NOTE =
  '---\nname: 退款对账\ndescription: 退款对不上先查时区\nmetadata:\n  type: feedback\n---\n\n先看 cron 时区。\n';
const lab = new Lab([[/The access that was missing before has been approved/, 'push']]);
let forge: MockForge;
let dataDir = '';
let path = '';

const bash = (command: string, text = 'OUT<<{{result}}>>') => [{ tool: 'bash', input: { command } }, { text }];
const start = (user = 'pm-bob', agent: 'pi' | 'claude-code' = 'pi') =>
  lab.brain({
    dataDir,
    user,
    env: { ...lab.trust(forge), PATH: path },
    settings: { agent, harness: `${forge.url}/${HARNESS}.git` },
  });
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
const sent = () => lab.mock.requests.at(-1)?.raw ?? '';

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  path = agentPath(lab);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n\n- BASE-RULE：回答用中文。\n');
  mkdirSync(join(seed, 'skills/deploy'), { recursive: true });
  writeFileSync(join(seed, 'skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: DEPLOY-SKILL\n---\n\n步骤\n');
  forge.addRepo(HARNESS, seed);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { gh: SECRET, harness: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: [REPO] })],
    ['admin add terminal:ops-carol', 'open terminal:main', `grant terminal:lead-lee own github/${REPO}`],
  );
  Object.assign(lab.scripts, {
    push: bash(
      'th-repo open order-service 2>/dev/null && cd projects/order-service && git checkout -qB fix/x && date +%s%N >> README.md && git commit -qam fix && git push -q origin HEAD:refs/heads/fix/x 2>&1 | tail -1; echo 完了',
      '结果：{{result}}\n网关：{{denials}}',
    ),
    learn: bash(`echo ${Buffer.from(NOTE).toString('base64')} | base64 -d > ../notes/global/refund.md`, '记住了。'),
    recall: bash('cat ../notes/global/n1-refund.md | tail -1', '回答：{{result}}'),
    peek: bash(`env; cat ${homedir()}/.th-secret ~/.pi/agent/models.json $PI_CODING_AGENT_DIR/models.json 2>&1`),
    slow: bash('sleep 297.7171'),
  });
});

after(() => lab.close(forge));

describe('Pi in the sandbox', { timeout: 600_000 }, () => {
  it("talks, and carries on after a restart; gets the team rules and skills; its count matches the brain's relay", async () => {
    let b = start();
    assert.match(await turn(b, '你好'), /收到「你好」。这是我们的第 1 轮对话/);
    assert.match(sent(), /BASE-RULE/);
    assert.match(sent(), /DEPLOY-SKILL/);
    assert.match(sent(), /You serve the whole team in a group/);
    assert.match(
      sent(),
      /projects\/README\.md[\s\S]*read the AGENTS\.md in its root/,
      "it has to read a repository's rules itself",
    );
    await stop(b);
    b = start();
    assert.match(await turn(b, '还记得吗'), /这是我们的第 2 轮对话/);
    await stop(b);
    const context = join(
      dataDir,
      's',
      String(rows(dataDir, 'SELECT session_key AS k FROM topics')[0]?.k),
      'context.json',
    );
    assert.ok(JSON.parse(readFileSync(context, 'utf8')).tokens > 0, 'how long the conversation is (D-130)');
    const usage = th(dataDir, ['usage']).split('\n').slice(1, 3);
    for (const l of usage) assert.match(l, / 一致$/, usage.join('\n'));
  });

  it('its notes are collected with who taught them; a new thread has them in the index, and using one names the teacher', async () => {
    const b = start('dev-dan');
    b.send('/thread learn');
    assert.match(await turn(b, 'SCRIPT:learn 不对，先看时区'), /已记录笔记：退款对账/);
    b.send('/thread fresh');
    const said = await turn(b, 'SCRIPT:recall 退款又对不上');
    assert.match(sent(), /退款对不上先查时区/, 'the index is in the system prompt');
    assert.match(said, /回答：先看 cron 时区/);
    assert.match(said, /参考笔记：「退款对账」（由 dev-dan 提供）/);
    await stop(b);
  });

  it('INV-08: cannot push without permission, and Pi knows why; after approval it runs again and pushes', async () => {
    const b = start();
    b.send('/thread push');
    const from = b.output.length;
    assert.match(await turn(b, 'SCRIPT:push 推上去'), /网关：.*pm-bob 没有 github\/acme\/order-service 的写入权限/);
    assert.equal(forge.ref(REPO, 'refs/heads/fix/x'), '');
    const id = /卡片 ([A-Z2-9]{6}):/.exec(await b.waitFor(/卡片 [A-Z2-9]{6}: .* 申请写入 /, 30_000, from))?.[1];
    b.send('/as lead-lee');
    const at = b.output.length;
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, at);
    assert.match(forge.author(REPO, forge.ref(REPO, 'refs/heads/fix/x')), /^pm-bob </);
    await stop(b);
  });

  it("INV-01: no real credentials in its environment and configuration, and nothing in the home directory of the brain's account is visible", async () => {
    const secret = join(homedir(), '.th-secret');
    writeFileSync(secret, 'HOME-SECRET\n');
    const b = start();
    b.send('/thread peek');
    const said = await turn(b, 'SCRIPT:peek');
    assert.match(said, /placeholder-not-a-secret/);
    assert.ok(!said.includes(SECRET) && !said.includes('HOME-SECRET'), said);
    await stop(b);
  });

  it('INV-09: Stop also stops the processes in the sandbox', async () => {
    const b = start();
    b.send('/thread slow');
    b.send('SCRIPT:slow');
    await until(() => processesWith('sleep 297.7171').length > 0, 60_000, 'running');
    const id = rows(dataDir, 'SELECT max(id) AS id FROM turns')[0]?.id;
    b.send(`/click reply:${id} stop`);
    await b.waitFor(/已停止/, 20_000);
    await until(() => processesWith('sleep 297.7171').length === 0, 5000, 'was stopped');
    assert.match(await turn(b, '还在吗'), /收到「/);
    await stop(b);
    await until(() => processesWith(dataDir).length === 0, 5000, 'no processes left');
  });

  it('a model error becomes one plain sentence; taking over carries on with pi, and it is picked up afterwards', async () => {
    lab.scripts.broken = [{ fail: 400 }];
    const b = start();
    b.send('/thread hand');
    assert.match(await turn(b, 'SCRIPT:broken 看看'), /✗ /);
    assert.match(b.errors, /mock-raw-error/);
    await turn(b, '先看看');
    const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
    const mine = lab.dir('me-');
    const provider = { baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine', models: [{ id: 'm' }] };
    writeFileSync(join(mine, 'models.json'), JSON.stringify({ providers: { mine: provider } }));
    const args = [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir];
    const env = { PI_CODING_AGENT_DIR: mine, PATH: path };
    const t = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    const command = await t.waitFor(/pi --session/);
    const p = await BrainProcess.command('bash', ['-c', `${command.trim()} --model mine/m -p 人工做的事`], env);
    assert.match(p.stdout, /收到「人工做的事」/, p.stderr);
    t.send('');
    await t.waitFor(/会话已交还/);
    assert.doesNotMatch(await turn(b, '接着做'), /新会话/);
    assert.match(sent(), /人工做的事/);
    await stop(b);
  });

  it('back to Claude Code: says the earlier conversation cannot be carried on, and gives what was said in the thread again', async () => {
    const b = start('pm-bob', 'claude-code');
    b.send('/thread hand');
    assert.match(await turn(b, '还在吗'), /智能体已更换，无法延续之前的对话/);
    assert.doesNotMatch(await turn(b, '再问一句'), /智能体已更换/);
    await stop(b);
  });
});
