// Acceptance (D-88, INV-19, INV-04): sandboxed and direct bots in one service. The service, sandbox and Claude Code are
// real, with a local Feishu and two mock models.
// - the direct one is only for authorized people, needs no enabling in groups and no approval, and can read this
//   machine; the sandboxed one needs enabling and approval as usual and cannot.
// - both have the team's repositories, each in its own directory; requests go to each one's own model, and the
//   sandboxed key is not given to the direct agent.
// - approval cards say which group, bot and task they come from; after a restart the original bots carry on.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { feishuKey } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockForge } from '../support/mock-forge.ts';
import { MockModel } from '../support/mock-model.ts';
import { testPort } from '../support/ports.ts';

const CHAT = 'oc_order_team';
const LOCAL = { id: 'cli_00000000000000b2', secret: 'local-secret', name: '本机助手' };
const KEYS = { box: 'sk-box-bot', local: 'sk-machine-own' };
const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;

const lab = new Lab();
/** The direct agent uses the machine's own sign-in; here that is the other mock model. */
const own = new MockModel(lab.scripts);
let feishu: MockFeishu;
let forge: MockForge;
let brain: BrainProcess;
let dataDir = '';
let start: () => Promise<void>;

const ask = (user: string, text: string, bots: string[], threadId?: string) =>
  feishu.say({ chat: CHAT, user, text, mention: true, bots, ...(threadId ? { threadId } : {}) }).message
    .thread_id as string;
const cardsOf = (topic: string, bot: string) => {
  const mine = feishu.thread(topic).filter((m) => m.sender.sender_type === 'app');
  return feishu.readable(topic).filter((_, i) => mine[i]?.sender.id === bot);
};
const shows = (topic: string, bot: string, text: RegExp) =>
  until(() => cardsOf(topic, bot).some((c) => text.test(c)), 90_000, `${bot}'s card says ${text}`);
const adminCard = () => feishu.dm('ou_ops').at(-1);
const waitCard = (text: string) =>
  until(() => !!adminCard()?.body.content.includes(text), 60_000, `private message to an admin: ${text}`);

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  const ownUrl = await own.start();
  [lab.mock.key, own.key] = [KEYS.box, KEYS.local];
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  feishu = await MockFeishu.start();
  feishu.addApp(LOCAL);
  feishu.members.set(CHAT, [
    ['ou_pm', '小王'],
    ['ou_dev', '老李'],
    ['ou_ops', '张姐'],
  ]);
  dataDir = lab.dir('mx-');
  const home = lab.dir('home-');
  writeFileSync(join(home, 'mine.txt'), 'only-on-this-machine');
  mkdirSync(join(home, 'bin'));
  Object.assign(lab.scripts, {
    look: bash(
      `cat ${home}/mine.txt 2>&1; cat projects/README.md; grep -c sk- ${dataDir}/secrets.json 2>&1 | tail -1; echo "key=$ANTHROPIC_API_KEY"`,
    ),
    push: bash(
      'th-repo open order-service 2>/dev/null && cd projects/order-service && echo {{arg}} >> README.md && git commit -qam x && git push origin HEAD:refs/heads/fix-{{arg}} 2>&1 | tail -1',
      '推送的结果：{{result}}',
    ),
    slow: bash('sleep 20; echo ok', '慢慢查完了'),
  });
  writeSecrets(dataDir, {
    ...{ gh: SECRET, feishu: APP_SECRET, model: KEYS.box },
    [feishuKey(LOCAL.id)]: LOCAL.secret,
  });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: ['acme/order-service'] })],
    ['admin add feishu:on_ops', `open feishu:${CHAT}`],
  );
  const env = {
    ...lab.trust(forge),
    ...{ HOME: home, PATH: `${join(home, 'bin')}:${agentPath(lab)}` },
    ...{ ANTHROPIC_BASE_URL: ownUrl, ANTHROPIC_API_KEY: KEYS.local },
  };
  start = async () => {
    await until(() => feishu.connections === 0, 10_000, 'the old long connection is closed');
    const computers = { listen: '127.0.0.1', port: testPort() };
    const bots = [{ name: LOCAL.name, feishu: { appId: LOCAL.id, domain: feishu.url }, direct: {} }];
    brain = lab.brain({ dataDir, settings: { feishu: { appId: APP_ID, domain: feishu.url }, bots, computers }, env });
    await until(() => feishu.connections === 2, 60_000, 'both bots connect to Feishu');
  };
  await start();
});

after(async () => {
  await own.stop();
  feishu?.close();
  await lab.close(forge);
});

describe('sandboxed and direct bots in use together', { timeout: 600_000 }, () => {
  it('the direct one is only for authorized people: others are not accepted until an admin authorizes them on the card, and the sandboxed one is not affected', async () => {
    const topic = ask('ou_dev', '看看环境 SCRIPT:look', [APP_ID, LOCAL.id]);
    await shows(topic, LOCAL.id, /仅管理员和授权的成员|没有使用|授权/);
    await shows(topic, APP_ID, /【green】/);
    assert.equal(own.requests.length, 0, 'words from people without authorization do not reach the direct agent');
    await waitCard('老李');
    assert.match(adminCard()?.body.content ?? '', /来自：群组「[^」]+」，机器人「本机助手」/);
    assert.equal(await feishu.clickButton('ou_ops', adminCard()?.message_id as string, 'allow'), '已授权');
  });

  it("INV-19: the direct one can read this machine and uses its sign-in; the sandboxed one cannot; both have the team's repositories", async () => {
    const before = lab.mock.requests.length;
    const topic = ask('ou_dev', '再看看环境 SCRIPT:look', [LOCAL.id]);
    await shows(topic, LOCAL.id, /only-on-this-machine/);
    const local = cardsOf(topic, LOCAL.id).at(-1) ?? '';
    assert.match(local, /order-service/);
    assert.match(local, new RegExp(`key=${KEYS.local}`));
    assert.equal(lab.mock.requests.length, before, "the sandboxed model received none of the direct one's requests");
    const box = ask('ou_dev', '沙箱里看看 SCRIPT:look', [APP_ID]);
    await shows(box, APP_ID, /OUT<</);
    const said = cardsOf(box, APP_ID).at(-1) ?? '';
    assert.match(said, /order-service/);
    assert.doesNotMatch(said, /only-on-this-machine|sk-/);
    assert.match(said, /No such file/);
  });

  it("INV-04: the direct one's pushes need no approval and the sandboxed one's do; the card names the group, bot and task, and the sandboxed one carries on after approval", async () => {
    const free = ask('ou_dev', '推上去 SCRIPT:push local', [LOCAL.id]);
    await shows(free, LOCAL.id, /new branch/);
    const asked = ask('ou_dev', '推上去 SCRIPT:push box', [APP_ID]);
    await waitCard('申请写入');
    const card = adminCard()?.body.content ?? '';
    assert.match(card, /来自：群组「[^」]+」，机器人「Team Harness」/);
    assert.match(card, /任务：推上去 SCRIPT:push box/);
    assert.equal(forge.ref('acme/order-service', 'refs/heads/fix-box'), '', 'nothing was pushed before the approval');
    await feishu.clickButton('ou_ops', adminCard()?.message_id as string, 'once');
    await until(
      () => rows(dataDir, "SELECT 1 FROM tickets WHERE status IN ('approved', 'used')").length > 0,
      30_000,
      'approval',
    );
    await until(() => cardsOf(asked, APP_ID).some((c) => c.startsWith('【green】')), 90_000, 'carried on to the end');
    assert.equal(cardsOf(asked, LOCAL.id).length, 0);
  });

  it("D-95: both sandboxed and direct bots can connect to members' own computers", async () => {
    const chat = async (bot: string, text: string, model: MockModel) => {
      feishu.say({ chat: '', user: 'ou_dev', text, private: true, bots: [bot] });
      const asked = () => model.requests.find((r) => r.lastUserMessage?.includes(text));
      await until(() => !!asked(), 60_000, `the front desk got "${text}"`);
      return asked()?.raw ?? '';
    };
    assert.match(await chat(APP_ID, '你能做什么', lab.mock), /manage_computer/);
    assert.match(await chat(LOCAL.id, '你会做什么', own), /manage_computer/);
  });

  it('INV-19: after a restart, each bot carries on its own tasks', async () => {
    const topic = ask('ou_dev', '慢慢查 SCRIPT:slow', [APP_ID, LOCAL.id]);
    const got = (m: MockModel) => m.requests.some((r) => r.lastUserMessage?.includes('慢慢查'));
    await until(() => got(lab.mock) && got(own), 60_000, 'all start working');
    brain.kill('SIGKILL');
    await brain.exited;
    await start();
    await Promise.all([shows(topic, APP_ID, /慢慢查完了/), shows(topic, LOCAL.id, /慢慢查完了/)]);
  });
});
