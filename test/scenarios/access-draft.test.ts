// Draft access configurations and notices to admins (D-57, INV-12), with real git and the Harness repository on the
// mock code platform:
// - the agent can push a draft to the main branch of the Harness repository, but it takes no effect; the brain tells
//   admins privately every change and where each credential would go;
// - only an admin's click applies it, exactly as written on that card, whatever the repository says later; older cards
//   become void;
// - when someone changes permanent permissions or access configurations (including by command on the machine), every
//   admin is notified and can undo it with one click.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type BrainProcess, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const lab = new Lab();
let forge: MockForge;
let logs: MockForge;
let dataDir = '';
let b: BrainProcess;
let topics = 0;

type Config = { name: string; hosts: string[]; routes: object[]; resources: string[] };
const effective = () => rows(dataDir, 'SELECT * FROM systems').map((r) => JSON.parse(String(r.config_json)) as Config);

/** Has the agent push a draft to the main branch of the Harness repository. */
async function push(content: object | string) {
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  const b64 = Buffer.from(text).toString('base64');
  lab.scripts.draft = bash(
    `rm -rf h && git clone -q ${forge.url}/${HARNESS}.git h && cd h && mkdir -p access && echo ${b64} | base64 -d > access/logs.json && ` +
      'git add -A && git commit -qm draft && git push -q origin HEAD:main && echo 推好了',
  );
  assert.match(await turn(b, 'SCRIPT:draft 改一下接入配置'), /推好了/);
}

/** Opening a new thread makes the brain fetch the latest Harness repository; then switch back. */
async function newTopic() {
  b.send(`/thread t${++topics}`);
  await turn(b, '你好');
  b.send('/thread main');
}

/** Waits for the private card to the admin and returns its ID and content. */
async function card(what: RegExp, from: number): Promise<{ id: string; text: string }> {
  const line = await b.waitFor(new RegExp(`^\\[私聊 ops-carol\\] 卡片 \\S+: .*${what.source}`), 30_000, from);
  const id = /卡片 (\S+): /.exec(line)?.[1] as string;
  await new Promise((r) => setTimeout(r, 300));
  const mine = (l: string) => l.startsWith(`[私聊 ops-carol] 卡片 ${id}: `) || l.startsWith('  ');
  return { id, text: b.output.slice(from).split('\n').filter(mine).join('\n') };
}

/** Clicks as someone else and returns the feedback. */
async function click(who: string, id: string, button: string): Promise<string> {
  const from = b.output.length;
  b.send(`/as ${who}`);
  b.send(`/click ${id} ${button}`);
  return b.waitFor(/提示（给/, 30_000, from);
}

before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  logs = new MockForge(lab.dir('logs-'), SECRET, { kind: 'logs' });
  await forge.start();
  await logs.start();
  const seed = lab.dir('seed-');
  mkdirSync(join(seed, 'access'));
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n');
  forge.addRepo(HARNESS, seed);
  dataDir = lab.dir('draft-');
  writeSecrets(dataDir, { gh: SECRET, harness: SECRET, logs: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: [HARNESS] })],
    ['admin add terminal:ops-carol', 'open terminal:main', `grant terminal:pm-bob write github/${HARNESS}`],
  );
  const settings = { harness: `${forge.url}/${HARNESS}.git` };
  b = lab.brain({ dataDir, user: 'pm-bob', settings, env: lab.trust(forge, logs) });
});

after(() => lab.close(forge, logs));

describe('draft access configurations: applied only after an admin has seen the changes and clicked', {
  timeout: 600_000,
}, () => {
  it('INV-12: pushing to the main branch applies nothing; only admins can click; what applies is what the card says, not the latest in the repository', async () => {
    const c = accessConfig(logs, { key: 'logs', resources: ['order'] });
    let from = b.output.length;
    await push(c);
    await newTopic();
    const first = await card(/接入 logs 待确认/, from);
    assert.equal(effective().length, 1, 'the push to the main branch applied nothing');
    assert.match(first.text, new RegExp(`凭据 logs 将发送到新的主机 ${logs.host}`));
    assert.match(first.text, /新增业务仓库（已启用的群组可读）：order/);
    for (const r of c.routes) assert.ok(first.text.includes(r.path), `the card should have ${r.path}`);

    // The draft changed: the old card is void, and a new one has the new changes.
    from = b.output.length;
    await push({ ...c, resources: ['order', 'pay'] });
    await newTopic();
    const second = await card(/接入 logs 待确认/, from);
    assert.notEqual(second.id, first.id);
    assert.match(second.text, /新增业务仓库（已启用的群组可读）：pay/);
    assert.match(await click('ops-carol', first.id, 'apply'), /未生效：此卡片已失效/);
    assert.match(await click('pm-bob', second.id, 'apply'), /未生效：仅管理员可以确认/);
    assert.equal(effective().length, 1);

    // The repository gained another resource that the brain has not seen when the click comes: only what is on the card
    // applies.
    await push({ ...c, resources: ['order', 'pay', 'salary'] });
    assert.match(await click('ops-carol', second.id, 'apply'), /已生效/);
    assert.deepEqual(effective().find((s) => s.name === 'logs')?.resources, ['order', 'pay']);
    assert.match(await click('ops-carol', second.id, 'apply'), /未生效：已批准/);
    b.send('/as pm-bob');
  });

  it("a mistake in the draft is pointed out and what is in effect stays; the brain's own credentials cannot be used either", async () => {
    let from = b.output.length;
    await push('{ 写坏了');
    await newTopic();
    assert.match((await card(/logs 的接入配置/, from)).text, /草稿无效/);
    from = b.output.length;
    await push({ ...accessConfig(logs, { key: 'model', resources: ['order'] }) });
    await newTopic();
    assert.match((await card(/logs 的接入配置/, from)).text, /model 是服务自身使用的凭据/);
    assert.equal(effective().length, 2);
  });
});

describe('every admin hears about permission changes (D-57)', { timeout: 300_000 }, () => {
  it('changing permanent permissions on the machine: admins are notified, and Undo takes it back; nobody else can click', async () => {
    const from = b.output.length;
    th(dataDir, ['grant', 'terminal:qa-amy', 'write', `github/${HARNESS}`]);
    const n = await card(/（本机） 更改了长期权限/, from);
    assert.match(n.text, /新增：.*qa-amy 可写入 harness/);
    const held = () => rows(dataDir, `SELECT * FROM relations WHERE subject = 'user:terminal:qa-amy'`).length;
    assert.match(await click('qa-amy', n.id, 'undo'), /未生效：仅管理员可以更改长期权限/);
    assert.equal(held(), 1);
    assert.match(await click('ops-carol', n.id, 'undo'), /已撤销/);
    assert.equal(held(), 0);
  });

  it('changing an access configuration on the machine: the notice lists the changes, and the previous one can be restored', async () => {
    const from = b.output.length;
    const file = join(lab.dir('cfg-'), 'logs.json');
    const now = JSON.parse(th(dataDir, ['connect', '--export', 'logs'])) as Config;
    writeFileSync(file, JSON.stringify({ ...now, resources: ['order'] }));
    th(dataDir, ['connect', file, '--yes']);
    const n = await card(/修改了接入配置 logs/, from);
    assert.match(n.text, /移除业务仓库（已启用的群组可读）：pay/);
    assert.match(await click('ops-carol', n.id, 'undo'), /恢复到之前的配置/);
    await until(() => effective().find((s) => s.name === 'logs')?.resources.length === 2, 5000, 'goes back');
    assert.ok(
      rows(dataDir, `SELECT * FROM relations WHERE subject = 'res:logs/pay'`).length,
      'the resources are registered again too',
    );
  });
});
