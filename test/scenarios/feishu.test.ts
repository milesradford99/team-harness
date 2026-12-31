// Acceptance for the Feishu adapter: the brain connects to a local Feishu mock over the long connection, real git and
// curl in the sandbox reach the mock code platform through the gateway, and the model is a mock.
// - Steps 1 to 3 of the script: QA opens a thread and a developer replies, and these ordinary messages trigger nothing;
//   the product manager asks for the cause, and the agent gets the earlier discussion with its authors;
//   the developer has it fix the bug, and the agent pushes to a feature branch and opens a PR; the link comes back to
//   the same thread, and the commit's author is the developer.
// - Steps 4 and 6 in Feishu: the product manager has no write access, the card in the thread says who it waits for, and
//   an admin clicks in a private chat; people who cannot approve only see a message; after approval it runs again and
//   pushes.
// - An @ in an external group only gets one sentence of explanation (INV-04).
// - The position in the history survives a restart: discussion already given to the agent is not brought along again.
// Neither the real Feishu nor real model quota is used.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { until } from '../support/brain.ts';
import { accessConfig, bash, Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, type FeishuMessage, MockFeishu } from '../support/mock-feishu.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const CHAT = 'oc_order_team';
const PEOPLE: [string, string][] = [
  ['ou_qa', 'qa-amy'],
  ['ou_pm', 'pm-bob'],
  ['ou_dev', 'dev-dan'],
  ['ou_ops', 'ops-carol'],
];
const lab = new Lab([[/The access that was missing before has been approved/, 'push']]);
const { mock } = lab;
let feishu: MockFeishu;
let forge: MockForge;

/**
 * A new data directory with permissions set: the group CHAT is enabled, the developer can write the order repository,
 * and the admin is ops-carol.
 */
function newDataDir(): string {
  const dataDir = lab.dir('d-');
  writeSecrets(dataDir, { gh: SECRET, feishu: APP_SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: ['acme/order-service'] })],
    ['admin add feishu:on_ops', `open feishu:${CHAT}`, 'grant feishu:on_dev write github/acme/order-service'],
  );
  return dataDir;
}

/**
 * Starts a brain connected to Feishu. The Feishu mock pushes only to the first long connection, so stop the previous
 * brain first.
 */
async function startBrain(dataDir = newDataDir()) {
  await lab.killBrains();
  await until(() => feishu.connections === 0, 10_000, 'the old long connection is closed');
  const connects = feishu.connects;
  const settings = { feishu: { appId: APP_ID, domain: feishu.url } };
  const b = lab.brain({ dataDir, settings, env: lab.trust(forge) });
  await until(
    () => feishu.connects > connects && feishu.connections === 1,
    30_000,
    'the brain opens the Feishu long connection',
  );
  return { b, dataDir };
}

const brainSaid = (threadId: string) => feishu.readable(threadId);
const said = (threadId: string, re: RegExp) => brainSaid(threadId).some((t) => re.test(t));
const user = (name: string) => (PEOPLE.find(([, n]) => n === name) as [string, string])[0];
const promptsWith = (text: string) => mock.requests.filter((r) => r.lastUserMessage?.includes(text));

/** The card is no longer the blue of work in progress. */
const ENDED = /^【(?!blue)/;

/** The latest private card to the admin. */
function card(): FeishuMessage {
  const c = feishu.dm('ou_ops').at(-1);
  assert.ok(c, 'the admin got a private approval card');
  return c;
}

const click = (who: string, button: string) => feishu.clickButton(user(who), card().message_id, button);

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  feishu = await MockFeishu.start();
  feishu.members.set(CHAT, PEOPLE);
  feishu.members.set('oc_partner', PEOPLE);
  feishu.external.add('oc_partner');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const pr = JSON.stringify({ title: 'fix: 翻页差一', head: 'fix/paging', base: 'main' });
  Object.assign(lab.scripts, {
    // Step 3 of the script: fix on a feature branch, push, open a PR.
    'fix-pr': [
      {
        tool: 'Bash',
        input: {
          command:
            `th-repo open order-service 2>/dev/null && cd projects/order-service && git checkout -qb fix/paging && ` +
            `echo fix >> README.md && git commit -qam 'fix: 翻页差一' && git push -q origin fix/paging && ` +
            `curl -s -X POST -H 'content-type: application/json' -d '${pr}' ${forge.url}/api/v3/repos/acme/order-service/pulls`,
          description: 'fix and open PR',
        },
      },
      { text: '修好了，PR：{{result}}' },
    ],
    // Steps 4 and 6 of the script: push a branch.
    push: bash(
      'th-repo open order-service 2>/dev/null && cd projects/order-service && echo x >> README.md && git commit -qam x && git push origin HEAD:refs/heads/pm-fix 2>&1 | tail -1',
      '推送的结果：{{result}}\n{{denials}}',
    ),
  });
});

after(async () => {
  feishu?.close();
  await lab.close(forge);
});

describe('the Feishu adapter', { timeout: 600_000 }, () => {
  it('steps 1 to 3 of the script: the discussion is only context; asking for the cause brings it along; the fix is pushed to a feature branch with a PR, and the link is posted', async () => {
    await startBrain();
    // Step 1: QA opens a thread and a developer replies, both without an @.
    const { message: root } = feishu.say({ chat: CHAT, user: user('qa-amy'), text: '订单列表翻到第二页少了一条' });
    const topic = root.thread_id as string;
    feishu.say({ chat: CHAT, user: user('dev-dan'), threadId: topic, text: '我也复现了，每页都少最后一条' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(brainSaid(topic), [], 'ordinary messages do not trigger the brain');

    // Step 2: the product manager asks for the cause with an @.
    feishu.say({ chat: CHAT, user: user('pm-bob'), threadId: topic, text: '这是什么原因？', mention: true });
    await until(() => said(topic, ENDED), 120_000, 'the turn of step 2 is over');
    const asked = promptsWith("pm-bob's command: 这是什么原因？");
    assert.ok(asked.length, "the model received the product manager's command");
    const p = asked[0]?.lastUserMessage ?? '';
    assert.match(p, /\[qa-amy\] 订单列表翻到第二页少了一条/);
    assert.match(p, /\[dev-dan\] 我也复现了，每页都少最后一条/);
    assert.ok(said(topic, /收到「/), "the agent's answer came back to the same thread");

    // Step 3: the developer has it fix the bug with an @.
    feishu.say({
      chat: CHAT,
      user: user('dev-dan'),
      threadId: topic,
      text: '修一下，提个 MR SCRIPT:fix-pr',
      mention: true,
    });
    await until(() => said(topic, /修好了，PR：/), 180_000, 'the reply to step 3');
    assert.ok(said(topic, /acme\/order-service\/pull\/1/), 'the PR link came back to the thread');
    assert.match(
      forge.author('acme/order-service', 'fix/paging'),
      /^dev-dan </,
      "the commit's author is this turn's requester",
    );
    const fixPrompt = promptsWith("dev-dan's command: 修一下")[0]?.lastUserMessage ?? '';
    assert.doesNotMatch(
      fixPrompt,
      /订单列表翻到第二页/,
      'discussion already given to the agent last turn is not repeated',
    );
  });

  it('steps 4 and 6 in Feishu: the product manager cannot push, and an admin is asked privately; others only see a message; after approval it runs again and pushes, with one card in the thread throughout', async () => {
    await startBrain();
    const { message: root } = feishu.say({
      chat: CHAT,
      user: user('pm-bob'),
      text: '你直接改了推上去 SCRIPT:push',
      mention: true,
    });
    const topic = root.thread_id as string;
    await until(() => said(topic, ENDED), 120_000, 'the turn is over');
    assert.equal(forge.ref('acme/order-service', 'refs/heads/pm-fix'), '');
    assert.ok(said(topic, /等待 ops-carol 审批/), 'the thread only says who it waits for');
    assert.match(card().body.content, /pm-bob 申请写入 order-service/);

    const before = brainSaid(topic).length;
    assert.match(await click('pm-bob', 'once'), /未生效：需由 ops-carol 处理/);
    assert.match(await click('ops-carol', 'once'), /已批准/);
    assert.match(card().body.content, /已批准，仅本次有效。处理人：ops-carol/, 'the card was replaced by the result');
    await until(
      () => forge.ref('acme/order-service', 'refs/heads/pm-fix') !== '',
      120_000,
      'the turn that ran again pushed',
    );
    assert.match(forge.author('acme/order-service', 'pm-fix'), /^pm-bob </);
    await until(() => said(topic, /^【green】/), 60_000, 'the card says it is done');
    assert.ok(said(topic, /ops-carol 已批准本次写入 order-service/));
    assert.equal(brainSaid(topic).length, before, 'from the question to the end, this is the only card in the thread');
  });

  it('INV-04: an @ in an external group only gets one sentence of explanation and starts no turn', async () => {
    await startBrain();
    const { message } = feishu.say({ chat: 'oc_partner', user: user('pm-bob'), text: '看看订单', mention: true });
    const topic = message.thread_id as string;
    await until(() => said(topic, /包含外部成员/), 30_000, 'says it will not answer');
    assert.equal(promptsWith('看看订单').length, 0);
  });

  it('the position in the history survives a restart: discussion given to the agent before is not brought along again', async () => {
    const { b, dataDir } = await startBrain();
    const { message: root } = feishu.say({ chat: CHAT, user: user('qa-amy'), text: '重启前的讨论' });
    const topic = root.thread_id as string;
    feishu.say({ chat: CHAT, user: user('pm-bob'), threadId: topic, text: '第一次问', mention: true });
    await until(() => said(topic, ENDED), 120_000, 'the first turn is over');
    assert.match(promptsWith("pm-bob's command: 第一次问")[0]?.lastUserMessage ?? '', /重启前的讨论/);

    b.kill('SIGTERM');
    await b.exited;
    await startBrain(dataDir);
    feishu.say({ chat: CHAT, user: user('qa-amy'), threadId: topic, text: '重启后的讨论' });
    feishu.say({ chat: CHAT, user: user('pm-bob'), threadId: topic, text: '第二次问', mention: true });
    await until(
      () => promptsWith("pm-bob's command: 第二次问").length > 0,
      120_000,
      "the second turn's command reached the model",
    );
    const p = promptsWith("pm-bob's command: 第二次问")[0]?.lastUserMessage ?? '';
    assert.match(p, /重启后的讨论/);
    assert.doesNotMatch(p, /重启前的讨论/);
  });
});
