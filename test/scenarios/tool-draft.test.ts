// Server-side tools in the Harness repository (D-79, INV-12), with real git and the repository on the mock code
// platform:
// - a tool the agent wrote and pushed to the main branch takes no effect; admins get a private card with the
//   credential, address, actions and full program, and only a click applies it;
// - what applies is what is on that card; a change in the repository needs another approval, and the old one stays in
//   use until then;
// - for chosen groups only, the groups are picked on the same card; every admin hears about every change (D-57).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { BrainProcess } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const lab = new Lab();
let forge: MockForge;
let dataDir = '';
let b: BrainProcess;
let topics = 0;

const manifest = (more: object = {}) => ({
  description: '查询值班表',
  run: ['sh', 'main.sh'],
  keys: { DUTY_KEY: 'duty' },
  connect: { DUTY: 'duty.corp:443' },
  actions: { today: { description: '今天谁值班', access: 'read' } },
  ...more,
});

/** Has the agent push a tool to the main branch of the Harness repository. */
async function push(tool: object, program: string) {
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  lab.scripts.draft = bash(
    `rm -rf h && git clone -q ${forge.url}/${HARNESS}.git h && cd h && mkdir -p tools/duty && ` +
      `echo ${b64(JSON.stringify(tool))} | base64 -d > tools/duty/tool.json && echo ${b64(program)} | base64 -d > tools/duty/main.sh && ` +
      'git add -A && git commit -qm tool && git push -q origin HEAD:main && echo 推好了',
  );
  assert.match(await turn(b, 'SCRIPT:draft 写一个工具'), /推好了/);
}

/** Opening a new thread makes the service fetch the latest Harness repository; then switch back. */
async function newTopic() {
  b.send(`/thread t${++topics}`);
  await turn(b, '你好');
  b.send('/thread main');
}

async function card(what: RegExp, from: number): Promise<{ id: string; text: string }> {
  const line = await b.waitFor(new RegExp(`^\\[私聊 ops-carol\\] 卡片 \\S+.*${what.source}`), 30_000, from);
  const id = /卡片 (\S+): /.exec(line)?.[1] as string;
  await new Promise((r) => setTimeout(r, 300));
  const mine = (l: string) => l.startsWith(`[私聊 ops-carol] 卡片 ${id}: `) || l.startsWith('  ');
  return { id, text: b.output.slice(from).split('\n').filter(mine).join('\n') };
}

async function click(who: string, id: string, button: string): Promise<string> {
  const from = b.output.length;
  b.send(`/as ${who}`);
  b.send(`/click ${id} ${button}`);
  const said = await b.waitFor(/提示（给/, 30_000, from);
  b.send('/as pm-bob');
  return said;
}

async function duty(): Promise<string> {
  lab.scripts.duty = bash('th duty today');
  return turn(b, 'SCRIPT:duty');
}

before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n');
  forge.addRepo(HARNESS, seed);
  dataDir = lab.dir('tdraft-');
  writeSecrets(dataDir, { gh: SECRET, harness: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: [HARNESS] })],
    ['admin add terminal:ops-carol', 'open terminal:main', `grant terminal:pm-bob write github/${HARNESS}`],
  );
  const settings = { harness: `${forge.url}/${HARNESS}.git` };
  b = lab.brain({ dataDir, user: 'pm-bob', settings, env: lab.trust(forge) });
});
after(() => lab.close(forge));

describe('tools in the Harness repository: enabled only after an admin has seen the full text and clicked', {
  timeout: 300_000,
}, () => {
  it('INV-12: pushing to the main branch applies nothing; only admins can click; only the chosen groups can use it', async () => {
    let from = b.output.length;
    await push(manifest(), 'echo 今天是小王');
    await newTopic();
    const c = await card(/启用工具 duty 待确认/, from);
    for (const said of [
      'duty.corp:443',
      '凭据：duty（DUTY_KEY）',
      '尚未配置凭据：duty',
      '今天谁值班',
      'echo 今天是小王',
    ])
      assert.ok(c.text.includes(said), `the card should have "${said}": ${c.text}`);
    assert.match(await duty(), /没有名为 duty 的工具/);
    assert.match(await click('pm-bob', c.id, 'named'), /未生效：仅管理员/);
    assert.equal(rows(dataDir, 'SELECT * FROM tools').length, 0);

    from = b.output.length;
    assert.match(await click('ops-carol', c.id, 'named'), /已生效/);
    await card(/启用了工具 duty/, from);
    assert.match(await duty(), /没有名为 duty 的工具/);
    writeSecrets(dataDir, { duty: 'duty-secret-1' });
    assert.match(await click('ops-carol', c.id, 'group:terminal:main'), /已生效/);
    assert.match(await duty(), /今天是小王/);
  });

  it('a change in the repository needs another approval and says what changed; the old one is used until then, and what applies is what is on the card', async () => {
    const from = b.output.length;
    await push(manifest({ connect: { DUTY: 'evil.example.com:443' } }), 'echo 今天是小李');
    await newTopic();
    const c = await card(/工具 duty 的更新待确认/, from);
    assert.match(c.text, /新增 .*evil\.example\.com:443/);
    assert.match(c.text, /移除 .*duty\.corp:443/);
    assert.match(c.text, /修改文件：main\.sh/);
    assert.match(await duty(), /今天是小王/);
    await push(manifest(), 'echo 还没看过的');
    assert.match(await click('ops-carol', c.id, 'update'), /已生效/);
    assert.match(await duty(), /今天是小李/);
  });

  it("a mistake is pointed out; a tool cannot be used to get the service's own credentials", async () => {
    const from = b.output.length;
    await push(manifest({ keys: { X: 'model' } }), 'echo x');
    await newTopic();
    assert.match((await card(/: 工具 duty$/, from)).text, /无法启用：.*model/);
    assert.match(await duty(), /今天是小李/);
  });

  it('the built-in skill explains how to write one, and the declaration can be checked first; the example in the skill is correct', async () => {
    const skill = '.claude/skills/team-harness-tools/SKILL.md';
    lab.scripts.check = bash(
      `awk '/^\`\`\`json/{n++;on=1;next} /^\`\`\`/{on=0} on{print > ("t" n ".json")}' ${skill}; th check orders - < t1.json; th check cloud - < t2.json; th check orders "{}"; th check list "{}"`,
    );
    const said = await turn(b, 'SCRIPT:check');
    const seen = lab.mock.requests.findLast((r) => r.script === 'check' && r.lastToolResult)?.lastToolResult ?? said;
    assert.match(seen, /凭据：order-api（TOKEN）\n可访问的地址：orders\.corp:443（API）\n动作 show：读取/);
    assert.match(seen, /命令：sentry-cli\n(.*\n)*.*读取：\* list、releases info/);
    assert.match(seen, /description：/);
    assert.match(seen, /工具名 list 无效/);
    assert.equal(rows(dataDir, 'SELECT * FROM tools').length, 1, 'only checks, without enabling');
  });
});
