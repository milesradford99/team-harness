// Acceptance (D-89, INV-16, INV-19): four bots (two sandboxed, two direct) share one network line, each with its own
// switch.
// The service, sandbox and Claude Code are real; Feishu, the model and the VPN are mocks; the model's address can also
// be reached from this machine, so bypassing the line would show.
// - bots with the switch on send only through the line and fail when it is down, never falling back to this machine;
//   bots with it off send directly and work even when the line is down;
// - each has its switch in the admin console, and turning it on first really asks once through the line; a bot without
//   credentials or a connection does not affect the others.
//
// Needs Linux, bubblewrap, socat, ripgrep and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { feishuKey, readSettings, type Settings, writeSettings } from '../../src/config/index.ts';
import { Grants } from '../../src/policy/index.ts';
import { agentPath } from '../support/agents.ts';
import { CLI, keyAccount, NODE_ARGS, until } from '../support/brain.ts';
import { appliedOf, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockLine, VPN_EXIT } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const CHAT = 'oc_order_team';
/** The second sandboxed bot's own account. */
const SECOND = 'model-00000000000000b2';
const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const app = (n: string, name: string) => ({ id: `cli_00000000000000${n}`, secret: `secret-${n}`, name });
const BOX = app('b2', '沙箱直发');
const LINED = app('c3', '直连走线路');
const FREE = app('d4', '直连直发');
const BROKEN = app('e5', '没有凭证');

const lab = new Lab();
let line: MockLine;
let feishu: MockFeishu;
let dataDir = '';
let web: WebClient;

const ask = (words: string, bot: string) =>
  feishu.say({ chat: CHAT, user: 'ou_ops', text: words, mention: true, bots: [bot] }).message.thread_id as string;
const shows = (topic: string, want: RegExp) =>
  until(() => feishu.readable(topic).some((c) => want.test(c)), 40_000, `the card says ${want}`).catch((e: Error) => {
    throw new Error(`${e.message}\n${feishu.readable(topic).join('\n')}`);
  });
const asked = (words: string) => lab.mock.requests.filter((r) => r.raw?.includes(words)).length;
/** Asks something, and checks the answer and whether it went through the line. */
async function through(words: string, bot: string): Promise<boolean> {
  line.vpn.length = 0;
  await shows(ask(words, bot), new RegExp(`收到「.*${words}`));
  return line.vpn.some((h) => h === new URL(lab.modelUrlInside).host);
}

before(async () => {
  await lab.start('openssl');
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrlInside);
  feishu = await MockFeishu.start();
  for (const b of [BOX, LINED, FREE]) feishu.addApp(b);
  feishu.members.set(CHAT, [['ou_ops', '张姐']]);
  dataDir = lab.dir('lb-');
  const service = keyAccount(lab.modelUrlInside);
  const at = ({ id, name }: typeof BOX) => ({ name, feishu: { appId: id, domain: feishu.url } });
  writeSecrets(dataDir, {
    ...{ feishu: APP_SECRET, model: 'sk-first', [SECOND]: 'sk-second' },
    ...Object.fromEntries([BOX, LINED, FREE].map((b) => [feishuKey(b.id), b.secret])),
  });
  setupAccess(dataDir, [], ['admin add feishu:on_ops', `open feishu:${CHAT}`]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  new Grants(db, 'test').useBot(`feishu:${CHAT}`, BOX.id, true);
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  const env = {
    ...{ HOME: lab.dir('home-'), PATH: agentPath(lab), NODE_EXTRA_CA_CERTS: line.caFile },
    ...{ ANTHROPIC_BASE_URL: lab.modelUrlInside, ANTHROPIC_API_KEY: 'mine', TH_LINE_CHECK_MS: '500' },
  };
  const brain = lab.brain({
    dataDir,
    env,
    settings: {
      accounts: { model: service, [SECOND]: { ...service, name: '第二个' } },
      feishu: { appId: APP_ID, domain: feishu.url },
      line: { proxy: line.proxy, exit: VPN_EXIT, check: 'http://trace.test/', domains: ['0.0.0.0'] },
      bots: [
        { ...at(BOX), model: { account: SECOND, name: 'claude-sonnet-5-5' }, useLine: false },
        { ...at(LINED), direct: {} },
        { ...at(FREE), direct: {}, useLine: false },
        { ...at(BROKEN), direct: {}, useLine: false },
      ],
    },
  });
  await until(() => feishu.connections === 4, 60_000, 'every one with credentials connects to Feishu').catch(
    (e: Error) => {
      throw new Error(`${e.message}\n${brain.errors}`);
    },
  );
  const args = [...NODE_ARGS, '--import', PRELOAD, CLI, '--data-dir', dataDir];
  web = await WebClient.start(process.execPath, args, { ...env, TH_TEST_FEISHU: feishu.url });
});

after(async () => {
  await web?.stop();
  feishu?.close();
  await lab.killBrains();
  await line?.stop();
  await lab.close();
});

describe('four bots share a line, each with its own switch', {
  timeout: 600_000,
}, () => {
  it('INV-16, INV-19: on means through the line and off means direct, the same for sandboxed and direct bots', async () => {
    assert.equal(await through('第一个', APP_ID), true);
    assert.equal(await through('第二个', BOX.id), false);
    assert.equal(await through('第三个', LINED.id), true);
    assert.equal(await through('第四个', FREE.id), false);
  });

  it('INV-16: when the line is down, the ones that use it fail with a reason and send nothing from this machine; the ones that do not still work', async () => {
    line.down = true;
    line.drop();
    // The direct Claude Code retries by itself for minutes; do not wait for it to give up, and check at the end that
    // nothing leaked.
    const waiting = ask('断线乙', LINED.id);
    await shows(ask('断线甲', APP_ID), /网络线路不通/);
    assert.equal(await through('断线丙', BOX.id), false);
    assert.equal(await through('断线丁', FREE.id), false);
    assert.deepEqual([asked('断线甲'), asked('断线乙')], [0, 0], 'nothing was sent from this machine');
    assert.doesNotMatch(feishu.readable(waiting).join('\n'), /收到「/);
    const told = (scope: RegExp) =>
      feishu
        .dm('ou_ops')
        .map((m) => JSON.stringify(m))
        .filter((m) => m.includes('网络线路连接失败') && scope.test(m)).length;
    const each = () => [told(/沙箱模式（/), told(/直连模式（/)];
    await until(() => each().every(Boolean), 20_000, 'each side notifies the admins');
    await new Promise((r) => setTimeout(r, 2000));
    assert.deepEqual(
      [...each(), told(/沙箱直发|直连直发/)],
      [1, 1, 0],
      'one notice for each side, without naming bots that do not use the line',
    );
  });

  it('admin console: the one without credentials shows as not connected; the switch cannot be turned on while the line is down, turns on after verification once it is back, and can always be turned off', async () => {
    const { body } = await web.open('bots');
    const listed = (name: string) => text(body.split('<tr>').find((x) => x.includes(`<b>${name}</b>`)) ?? '');
    assert.match(listed('沙箱直发'), /沙箱模式，.*已连接 不经网络线路/);
    assert.match(listed('没有凭证'), /未连接/);
    assert.match(String(rows(dataDir, 'SELECT offline FROM pulse')[0]?.offline), new RegExp(BROKEN.id));

    const at = `bots/${BOX.id}`;
    const own = () => readSettings(dataDir)?.bots?.find((b) => b.feishu.appId === BOX.id);
    assert.match(text((await web.open(at)).body), /模型请求经网络线路连接：关/);
    assert.match(text((await web.press('bot-line', { bot: BOX.id, on: '1' })).body), /未开启。.*网络线路不通/);
    assert.equal(own()?.useLine, false, 'it did not pass, so it stays as it was');
    line.down = false;
    const on = text((await web.press('bot-line', { bot: BOX.id, on: '1' })).body);
    assert.match(on, /已开启，经线路验证通过。更改已生效.*模型请求经网络线路连接：开/);
    assert.equal(own()?.useLine, undefined);

    assert.match(text((await web.open('bots/first')).body), /模型请求经网络线路连接：开 出口 198\.51\.100\.20/);
    await web.press('bot-line', { bot: '', on: '' });
    assert.equal(readSettings(dataDir)?.useLine, false);
    assert.ok(readSettings(dataDir)?.line, 'the line is still there for the other bots');
    assert.equal(own()?.useLine, undefined, 'only this one changes');
    const page = text((await web.open('guide/line')).body);
    assert.match(page, /哪些机器人经过线路 .*：关 .*沙箱直发：开 .*直连走线路：开 .*直连直发：关/);
    assert.match(page, /经过线路的域名/, 'the list can be edited when a direct bot uses it');

    // A sandboxed bot is about to switch to direct mode and sets up the line first: after turning it on, back to the
    // switching page.
    const { line: saved } = readSettings(dataDir) as Settings;
    const back = { direct: '1', back: BOX.id, proxy: line.proxy, check: 'http://trace.test/', domains: '0.0.0.0' };
    await web.press('line-test', back);
    assert.match(text((await web.press('line-on')).body), /切换到直连模式.*网络线路已启用/);
    assert.equal(web.at, `bots/${BOX.id}?run=direct`);
    assert.deepEqual(readSettings(dataDir)?.line, saved);
  });

  it('INV-16, D-109: a switch changed in the admin console applies at once without a restart; with the line disabled everything is sent directly, and after enabling it again only through the line', async () => {
    const pid = () => rows(dataDir, 'SELECT pid FROM pulse')[0]?.pid;
    const was = pid();
    // Those from the outage are still retrying on the old line; wait for them, so they do not count for the later
    // checks.
    const left = () => rows(dataDir, "SELECT id FROM turns WHERE status IN ('running', 'pending')").length;
    await until(() => left() === 0, 120_000, 'everything before it is done');
    assert.equal(await through('关了线路的第一个', APP_ID), false);
    assert.equal(await through('开了线路的沙箱', BOX.id), true);

    const { line: saved } = readSettings(dataDir) as Settings;
    await web.open('guide/line');
    assert.match(text((await web.press('line-off')).body), /网络线路已停用.*更改已生效/);
    assert.equal(await through('没有线路的直连', LINED.id), false);
    writeSettings(dataDir, { ...(readSettings(dataDir) as Settings), line: saved });
    await until(() => appliedOf(dataDir).state === 'ok', 20_000, 'switched');
    assert.equal(await through('又有线路的直连', LINED.id), true);
    line.down = true;
    line.drop();
    await shows(ask('又断线', BOX.id), /网络线路不通/);
    assert.equal(asked('又断线'), 0, 'nothing was sent from this machine');
    assert.equal(pid(), was, 'the service did not restart');
  });
});
