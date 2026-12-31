// Acceptance (D-88, INV-19): one service with two Feishu bots, each with its own model and key. The brain and sandbox
// are real, with a local Feishu and two mock models.
// - an @ to both in the same thread: each answers and carries on its own conversation, with requests going only to its
//   own model service with its own key; the later one sees the earlier one's answer.
// - the second bot must be enabled in the group separately; the first bot sends admins the private cards for enabling
//   and approving, and the original bot carries on afterwards.
// - the same person has different IDs in the two apps, and permissions are given only once.
// - after a service restart, the original bot carries on unfinished tasks; when a bot is deleted, its tasks do not fall
//   to another one.
// Neither the real Feishu nor real model quota is used.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { feishuKey, type Settings } from '../../src/config/index.ts';
import { type BrainProcess, keyAccount, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockForge } from '../support/mock-forge.ts';
import { MockModel } from '../support/mock-model.ts';

const CHAT = 'oc_order_team';
const PEOPLE: [string, string][] = [
  ['ou_pm', '小王'],
  ['ou_dev', '老李'],
  ['ou_ops', '张姐'],
];
const SAVER = { id: 'cli_00000000000000b2', secret: 'saver-secret', name: '省钱助手' };
/** Its own account. */
const SAVING = 'model-00000000000000b2';
const KEYS = { first: 'sk-first-bot', saver: 'sk-saver-bot' };
const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;

const lab = new Lab([[/The access that was missing before has been approved/, 'push']]);
/** The second bot's model service. */
const cheap = new MockModel(lab.scripts, [[/The access that was missing before has been approved/, 'push']]);
let cheapUrl = '';
let feishu: MockFeishu;
let forge: MockForge;
let brain: BrainProcess;
let dataDir = '';

const settings = (bots = true): Partial<Settings> => ({
  feishu: { appId: APP_ID, domain: feishu.url },
  ...(bots
    ? {
        accounts: { [SAVING]: keyAccount(cheapUrl, '便宜的') },
        bots: [
          {
            name: SAVER.name,
            feishu: { appId: SAVER.id, domain: feishu.url },
            model: { account: SAVING, name: 'claude-haiku-5-5' },
          },
        ],
      }
    : {}),
});

async function start(bots = true) {
  await until(() => feishu.connections === 0, 10_000, 'the old long connection is closed');
  brain = lab.brain({ dataDir, settings: settings(bots), env: lab.trust(forge) });
  await until(() => feishu.connections === (bots ? 2 : 1), 30_000, 'every bot connects to Feishu');
}

/** Mentions one or two bots and returns the thread. */
const ask = (user: string, text: string, bots: string[], threadId?: string) =>
  feishu.say({ chat: CHAT, user, text, mention: true, bots, ...(threadId ? { threadId } : {}) }).message
    .thread_id as string;
/** A bot's cards in a thread, in the words people see. */
const cardsOf = (topic: string, bot: string) => {
  const mine = feishu.thread(topic).filter((m) => m.sender.sender_type === 'app');
  return feishu.readable(topic).filter((_, i) => mine[i]?.sender.id === bot);
};
const done = (topic: string, bot: string, n = 1) =>
  until(
    () => cardsOf(topic, bot).filter((c) => c.startsWith('【green】')).length >= n,
    90_000,
    `${bot} finished answering`,
  );
const prompts = (m: MockModel, text: string) => m.requests.filter((r) => r.lastUserMessage?.includes(text));
const adminCard = () => feishu.dm('ou_ops').at(-1);
/** The second bot was enabled in the group. */
const enable = async () => {
  const topic = ask('ou_pm', '先启用一下', [SAVER.id]);
  await until(() => !!adminCard()?.body.content.includes('申请启用'), 30_000, 'asks an admin to enable it in private');
  await feishu.clickButton('ou_ops', adminCard()?.message_id as string, 'open');
  await done(topic, SAVER.id);
  return topic;
};

before(async () => {
  await lab.start('git', 'openssl', 'curl', 'pgrep');
  cheapUrl = await cheap.start();
  lab.mock.key = KEYS.first;
  cheap.key = KEYS.saver;
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  Object.assign(lab.scripts, {
    push: bash(
      'th-repo open order-service 2>/dev/null && cd projects/order-service && echo {{arg}} >> README.md && git commit -qam x && git push origin HEAD:refs/heads/fix-$RANDOM 2>&1 | tail -1',
      '推送的结果：{{result}}',
    ),
    slow: bash('sleep 25; echo ok', '慢慢查完了'),
    // A program in the sandbox tries to pass for the first bot to use its model: writing the marker and owner itself
    // does not help (INV-19).
    forge: bash(
      `curl -s -m 20 -X POST -H 'content-type: application/json' -H 'x-th-relay: x' -H 'x-th-bot: ${APP_ID}' ` +
        `-d '{"model":"m","max_tokens":1,"messages":[{"role":"user","content":"冒充第一个"}]}' $ANTHROPIC_BASE_URL/v1/messages`,
    ),
  });
});

beforeEach(async () => {
  await lab.killBrains();
  feishu?.close();
  feishu = await MockFeishu.start();
  feishu.addApp(SAVER);
  feishu.members.set(CHAT, PEOPLE);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, {
    ...{ gh: SECRET, feishu: APP_SECRET, model: KEYS.first },
    ...{ [feishuKey(SAVER.id)]: SAVER.secret, [SAVING]: KEYS.saver },
  });
  const orders = accessConfig(forge, { key: 'gh', resources: ['acme/order-service'] });
  setupAccess(
    dataDir,
    [orders],
    ['admin add feishu:on_ops', `open feishu:${CHAT}`, 'grant feishu:on_dev write github/acme/order-service'],
  );
  await start();
});

after(async () => {
  await cheap.stop();
  feishu?.close();
  await lab.close(forge);
});

describe('several bots in one service', { timeout: 600_000 }, () => {
  it('INV-19: in one thread each carries on its own conversation, with requests only to its own model with its own key, and nothing in the sandbox can pass for another', async () => {
    await enable();
    const topic = ask('ou_pm', '为什么少一条', [APP_ID, SAVER.id]);
    await Promise.all([done(topic, APP_ID), done(topic, SAVER.id)]);
    for (const m of [lab.mock, cheap]) assert.ok(prompts(m, '为什么少一条').length > 0, 'both received the question');
    // Ask the second one again: it carries on its own conversation, and sees the first bot's answer with who said it.
    const first = lab.mock.requests.length;
    ask('ou_pm', '你同意吗', [SAVER.id], topic);
    await done(topic, SAVER.id, 2);
    assert.match(cardsOf(topic, SAVER.id).at(-1) ?? '', /这是我们的第 2 轮对话/, 'carries on its own conversation');
    assert.match(prompts(cheap, '你同意吗')[0]?.lastUserMessage ?? '', /\[机器人「Team Harness」\] 收到「/);
    assert.equal(lab.mock.requests.length, first, "the first bot's model received none of the second's requests");
    ask('ou_pm', '冒充 SCRIPT:forge', [SAVER.id], topic);
    await done(topic, SAVER.id, 3);
    assert.equal(lab.mock.requests.length, first, 'the forged request also went only to its own model');
    // The mock model refuses requests with no key or a wrong one, so they never reach requests; check the usage records
    // here as well.
    const used = rows(dataDir, 'SELECT DISTINCT bot, model FROM model_usage ORDER BY bot');
    assert.deepEqual(new Set(used.map((u) => u.bot)), new Set([null, SAVER.id]));
    const dirs = rows(dataDir, 'SELECT DISTINCT thread_key, session_key FROM topics');
    assert.equal(new Set(dirs.map((d) => d.session_key)).size, dirs.length, 'one working directory per conversation');
  });

  it('INV-04: the second bot must be enabled in the group separately, without affecting the first; the first bot sends the card, and the second goes on to answer once enabled', async () => {
    const [one, two] = [ask('ou_pm', '第一个能用', [APP_ID]), ask('ou_pm', '第二个还不能用', [SAVER.id])];
    await done(one, APP_ID);
    await until(() => !!adminCard(), 30_000, 'private message to an admin');
    assert.equal(prompts(cheap, '第二个还不能用').length, 0, 'does not answer before it is enabled');
    assert.match(adminCard()?.body.content ?? '', /申请启用机器人「省钱助手」/);
    assert.equal(feishu.dm('ou_ops', 1).length, 0, "admins only look at the first bot's chat");
    assert.match(await feishu.clickButton('ou_pm', adminCard()?.message_id as string, 'open'), /仅管理员/);
    assert.equal(await feishu.clickButton('ou_ops', adminCard()?.message_id as string, 'open'), '已启用');
    await done(two, SAVER.id);
    assert.equal(cardsOf(two, APP_ID).length, 0);
  });

  it("a person's permissions are given only once; without permission, the first bot asks an admin, and the second carries on after approval", async () => {
    await enable();
    const mine = ask('ou_dev', '推上去 SCRIPT:push dev', [SAVER.id]);
    await done(mine, SAVER.id);
    assert.match(
      cardsOf(mine, SAVER.id)[0] ?? '',
      /new branch/,
      "the permission was given to an ID in the first bot's app, and the second recognizes the person too",
    );
    const asked = ask('ou_pm', '推上去 SCRIPT:push pm', [SAVER.id]);
    await until(
      () => !!adminCard()?.body.content.includes('申请写入'),
      90_000,
      'asks an admin for approval in private',
    );
    assert.equal(feishu.dm('ou_ops', 1).length, 0);
    await feishu.clickButton('ou_ops', adminCard()?.message_id as string, 'once');
    await until(() => /new branch/.test(cardsOf(asked, SAVER.id)[0] ?? ''), 90_000, 'pushed after approval');
    assert.equal(cardsOf(asked, APP_ID).length, 0, 'not done by the first bot');
  });

  it("INV-19: after a restart the original bot carries on; a deleted bot's tasks are not taken by another", async () => {
    await enable();
    const topic = ask('ou_pm', '慢慢查 SCRIPT:slow', [SAVER.id]);
    await until(() => prompts(cheap, '慢慢查').length > 0, 60_000, 'starts working');
    brain.kill('SIGKILL');
    await brain.exited;
    const before = lab.mock.requests.length;
    await start();
    await until(
      () => cardsOf(topic, SAVER.id).some((c) => c.includes('慢慢查完了')),
      90_000,
      'the original bot is done',
    );
    assert.equal(cardsOf(topic, APP_ID).length, 0);
    const next = ask('ou_pm', '再查一次 SCRIPT:slow', [SAVER.id]);
    await until(() => prompts(cheap, '再查一次').length > 0, 60_000, 'starts working again');
    brain.kill('SIGKILL');
    await brain.exited;
    await start(false);
    const left = () => rows(dataDir, 'SELECT status, error FROM turns ORDER BY id DESC LIMIT 1')[0];
    await until(() => left()?.status === 'rejected', 60_000, 'says it was not done');
    assert.match(String(left()?.error), /该机器人已删除或暂停/);
    assert.equal(cardsOf(next, APP_ID).length, 0);
    assert.equal(lab.mock.requests.length, before, "the first bot's model was never asked");
  });
});
