// The page for reading records: really runs a turn that pushes without permission, and the page shows who asked, what
// was touched, which request waits for someone and what it cost; without the token or from another domain nothing can
// be read (changing things is in setup-guide.test.ts); HTML written by colleagues does not become part of the page; the
// content of credentials never appears.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, it } from 'node:test';
import { CLI, NODE_ARGS } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab();
let forge: MockForge;
let web: WebClient;

before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('gitlab-'), SECRET, { kind: 'gitlab' });
  await forge.start();
  const dataDir = lab.dir('web-');
  writeSecrets(dataDir, { gl: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gl', resources: ['acme/order-service'] })],
    ['admin add terminal:ops-carol', 'open terminal:main', 'grant terminal:lead-lee own gitlab/acme/order-service'],
  );
  lab.scripts.push = bash(
    'th-repo open order-service 2>/dev/null && cd projects/order-service && git push -q origin HEAD:refs/heads/x 2>&1 | tail -1',
  );
  const b = lab.brain({ dataDir, user: 'pm-bob', env: lab.trust(forge) });
  await turn(b, 'SCRIPT:push <script>alert(1)</script> 推一下');
  assert.equal(rows(dataDir, 'SELECT * FROM tickets').length, 1);
  b.send('/as lead-lee');
  await turn(b, '接着看一下');
  b.send('/as pm-bob');
  b.send('/private');
  b.send('私聊里问一句');
  await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓/u, 60_000);

  // Opened while the brain is running. The wizard was never used, but it is already in use, so the admin console opens
  // directly.
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
});

after(async () => {
  await web?.stop();
  await lab.close(forge);
});

it('the overview shows the pending approval and every question; opening a turn shows its requests, approvals and usage; HTML written by colleagues is only text', async () => {
  const home = await web.open('');
  assert.match(text(home.body), /待处理.*pm-bob 申请写入 .*order-service.*最近任务/);
  assert.match(home.body, /&lt;script&gt;alert\(1\)/);
  assert.ok(!home.body.includes('<script>alert'));
  const one = await web.open('turns/1');
  assert.match(
    text(one.body),
    /审批 .*[A-Z2-9]{6} gitlab\/acme\/order-service .*待审批.*访问记录.*写入 gitlab\/acme\/order-service/,
  );
  assert.match(text(one.body), /模型请求 \d+ 次 输入 Token \d/);
  assert.doesNotMatch(text(one.body), /此前的发起人/);
  const usage = await web.open('usage');
  assert.match(text(usage.body), /按成员.*pm-bob.*按群组/);
  const changes = await web.open('changes');
  assert.match(text(changes.body), /lead-lee.* 作为 .*order-service 的负责人/);
  for (const page of [home, one, usage, changes]) assert.ok(!page.body.includes(SECRET));
});

it('INV-03: when the person changes within a thread, the record says who came before: the working directory is shared, and a request may come from a script they left', async () => {
  const page = text((await web.open('turns/2')).body);
  assert.match(page, /发起人 (. )?lead-lee 此前的发起人 (. )?pm-bob 与本次任务共用工作目录/);
});

it('questions can be filtered by person, result and text', async () => {
  assert.match(text((await web.open('sessions?text=推一下&person=terminal%3Apm-bob')).body), /推一下.*共 1 条/);
  for (const none of ['status=failed', 'bot=another'])
    assert.match(text((await web.open(`sessions?${none}`)).body), /没有符合条件的会话/);
  assert.match(text((await web.open('sessions?bot=first')).body), /共 2 条/);
});

it('a private chat is recorded as a private chat with that person, not mixed with groups and members', async () => {
  const all = await web.open('sessions');
  assert.match(text(all.body), /私聊里问一句.*与 pm-bob 的私聊/);
  const link = /href="(sessions\?group=[^"]*dm[^"]*)"/.exec(all.body)?.[1] ?? '';
  const only = await web.open(link);
  assert.match(text(only.body), /私聊里问一句.*共 1 条/);
  for (const page of ['people', 'groups']) assert.doesNotMatch(text((await web.open(page)).body), /的私聊/);
});

it('finding the cause: from the bot all the way to the repository, matching the real permissions; a group that is not enabled can be enabled right there', async () => {
  const why = async (q: string) => text((await web.open(`why?${new URLSearchParams(q)}`)).body);
  const repo = 'repo=gitlab/acme/order-service';
  const bob = await why(`who=terminal:pm-bob&group=terminal:main&${repo}`);
  assert.match(bob, /可以使用，请注意：pm-bob 写入 acme\/order-service 需要审批/);
  assert.match(bob, /机器人.*运行正常.*已启用.*可以读取.*负责人 lead-lee审批/);
  assert.match(bob, /最近一次任务已受理/);
  const lastTask = async (q: string) => /\?turn=(\d+)/.exec((await web.open(`why?who=terminal:pm-bob${q}`)).body)?.[1];
  assert.deepEqual([await lastTask('&group=terminal:main'), await lastTask('')], ['1', '3']);
  assert.match(await why(`who=terminal:lead-lee&group=terminal:main&${repo}`), /各项检查均已通过，可以使用/);
  assert.match(await why('who=terminal:nobody'), /选择成员后显示结果/);
});

it('every page is listed in groups on the left; other names, or words run together, are found too', async () => {
  const { body } = await web.open('');
  const nav = /<nav aria-label="管理后台">(.*?)<\/nav>/s.exec(body)?.[1] ?? '';
  assert.equal(
    text(nav)
      .replace(/\s*\d+/g, '')
      .trim(),
    '概览 使用情况 任务记录 定时任务 后台任务 审批 用量 成员与权限 成员 群组 仓库 权限变更 机器人与工具 机器人 模型账号 外部工具 凭据 提示词 内网访问 成员电脑 成员任务页 系统 运行状态 版本更新 通用设置',
  );
  const found = async (q: string) => (await web.open(`search?q=${encodeURIComponent(q)}`)).body;
  assert.match(await found('凭据'), /href="keys"/);
  assert.match(await found('系统状态'), /href="status"/);
  for (const [q, href] of [
    ['概览', './'],
    ['使用情况', 'usage'],
    ['换模型', 'bots'],
    ['换 Key', 'accounts'],
    ['机器人没反应', 'why'],
    ['添加管理员', 'people'],
    ['设置', 'system'],
  ] as const)
    assert.ok((await found(q)).includes(`<a href="${href}">`), `searching for "${q}" should find ${href}`);
  assert.match(await found('order-service'), /href="repos\/gitlab%2Facme%2Forder-service"/);
  assert.match(text(await found('没有这个词')), /没有找到“没有这个词”.*在任务内容中搜索/);
  assert.ok(!(await found('<script>x')).includes('<script>x'));
});

it('without the token, with a wrong one or from another domain, nothing can even be read; the link that opens the browser works once', async () => {
  assert.equal((await web.raw('/')).status, 403);
  assert.equal((await web.raw('/x/')).status, 403);
  assert.equal((await web.raw('./', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await web.raw('/open/guess')).status, 403);
  assert.equal((await web.open('turns/999')).status, 404);
});
