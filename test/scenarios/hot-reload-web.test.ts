// Acceptance (D-109): after a change in the admin console, the page answers once the running service has switched; when
// it could not, it says why, keeps the old one running, reminds on every page, and can retry at once after a
// correction.
// The service is real; Feishu and the model are mocks. What happens to real tasks before and after is in
// hot-reload.test.ts.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSettings, type Settings, writeSettings } from '../../src/config/index.ts';
import { CLI, keyAccount, NODE_ARGS, until } from '../support/brain.ts';
import { appliedOf, bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { text, WebClient } from '../support/web-client.ts';

const CHAT = 'oc_order_team';
const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '省钱助手' };
const OTHER = 'model-00000000000000b2';
const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));

const lab = new Lab();
let feishu: MockFeishu;
let dataDir = '';
let web: WebClient;

const ask = (words: string) =>
  feishu.say({ chat: CHAT, user: 'ou_ops', text: words, mention: true, bots: [APP_ID] }).message.thread_id as string;
const shows = (topic: string, want: RegExp) =>
  until(() => feishu.readable(topic).some((c) => want.test(c)), 60_000, `the card says ${want}`);
const page = async (path: string) => text((await web.open(path)).body);
const press = async (name: string, fields: Record<string, string> = {}) => text((await web.press(name, fields)).body);
const pid = () => rows(dataDir, 'SELECT pid FROM pulse')[0]?.pid;

before(async () => {
  await lab.start();
  lab.scripts.slow = bash('sleep 8; echo ok', '慢慢查完了');
  feishu = await MockFeishu.start();
  feishu.addApp(HELPER);
  feishu.members.set(CHAT, [['ou_ops', '张姐']]);
  dataDir = lab.dir('hw-');
  writeSecrets(dataDir, { feishu: APP_SECRET, model: 'sk-first', [OTHER]: 'sk-other' });
  setupAccess(dataDir, [], ['admin add feishu:on_ops', `open feishu:${CHAT}`]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  const brain = lab.brain({
    dataDir,
    settings: {
      accounts: { model: keyAccount(lab.modelUrl), [OTHER]: keyAccount(lab.modelUrl, '另一个') },
      feishu: { appId: APP_ID, domain: feishu.url },
    },
  });
  await until(
    () => feishu.connections === 1,
    30_000,
    () => `连上飞书\n${brain.errors}`,
  );
  const args = [...NODE_ARGS, '--import', PRELOAD, CLI, '--data-dir', dataDir];
  web = await WebClient.start(process.execPath, args, { TH_TEST_FEISHU: feishu.url });
});

after(async () => {
  await web?.stop();
  await lab.close();
  feishu?.close();
});

describe('changes in the admin console apply without a restart', {
  timeout: 300_000,
}, () => {
  it('says it applied right after the change, for the time zone (D-129) and for adding and deleting bots too; nothing asks for a restart', async () => {
    const was = pid();
    await web.open('system');
    const seen = await press('stream', { on: '' });
    assert.match(seen, /已保存。更改已生效。.*流式显示回答：已关闭/);
    assert.doesNotMatch(seen, /重启服务|正在应用/);

    const there = () => new Date().toLocaleTimeString('sv-SE', { timeZone: 'Australia/Eucla' }).slice(0, 5);
    const before = there();
    const zoned = await press('timezone', { zone: 'Australia/Eucla' });
    assert.match(zoned, /已保存。更改已生效。.*时区：Australia\/Eucla（UTC\+8:45）/);
    assert.ok(
      [before, there()].some((t) => zoned.includes(`当前时间：今天 ${t}`)),
      zoned,
    );
    assert.match(await press('timezone', { zone: '' }), /已生效。.*时区：\S+（UTC\S*），与本机相同/);
    assert.equal(readSettings(dataDir)?.timezone, undefined);
    assert.match(await press('timezone', { zone: 'Mars/Olympus' }), /timezone 必须是 IANA/);

    assert.equal(appliedOf(dataDir).state, 'ok');

    await web.open('bots/add');
    const fill = { name: HELPER.name, app: HELPER.id, secret: HELPER.secret, domain: feishu.url };
    assert.match(await press('bot-manual', fill), /已添加。更改已生效。/);
    await until(() => feishu.connections === 2, 10_000, 'the new bot connects to Feishu');
    assert.match(await page('bots'), /省钱助手 .*已连接/);
    await web.open(`bots/${HELPER.id}`);
    assert.match(await press('bot-drop', { bot: HELPER.id }), /已删除。更改已生效。/);
    await until(() => feishu.connections === 1, 10_000, 'the deleted one is disconnected');
    assert.equal(pid(), was, 'the service did not restart');
  });

  it('when it could not switch, every page says why and the bots keep working; "Retry" after a correction recovers at once', async () => {
    writeSecrets(dataDir, { feishu: 'wrong-secret' });
    await until(() => appliedOf(dataDir).state === 'failed', 20_000, 'did not switch');
    for (const at of ['', 'bots', 'system']) {
      assert.match(await page(at), /更改已保存，但未能生效，服务仍按原来的设置运行：.*重试/, at);
    }
    const again = await press('stream', { on: '1' });
    assert.match(again, /更改已保存，但未能生效/);
    assert.doesNotMatch(again, /更改已生效/);
    await shows(ask('照常能用'), /收到「/);

    writeSecrets(dataDir, { feishu: APP_SECRET });
    assert.match(await press('apply'), /更改已生效/);
    assert.doesNotMatch(await page('bots'), /未能生效/);
  });

  it('an account that was replaced cannot be deleted while a task still uses it', async () => {
    const topic = ask('慢慢查 SCRIPT:slow');
    await until(() => lab.mock.requests.some((r) => r.raw?.includes('慢慢查')), 60_000, 'starts working');
    const s = readSettings(dataDir) as Settings;
    writeSettings(dataDir, { ...s, model: { account: OTHER, name: 'claude-sonnet-5-5' } });
    await until(() => appliedOf(dataDir).state === 'ok', 20_000, 'switched');
    await web.open('accounts');
    assert.match(await press('account-drop', { account: 'model' }), /正在执行的任务仍在使用该账号，任务完成后才能删除/);
    await shows(topic, /慢慢查完了/);
    await until(() => !(appliedOf(dataDir) as { busy: string[] }).busy.length, 10_000, 'no task uses it any more');
    assert.doesNotMatch(await press('account-drop', { account: 'model' }), /才能删除/);
    assert.equal(readSettings(dataDir)?.accounts?.model, undefined);
  });

  it('when a restart really is needed, says for what and how to do it', async () => {
    writeSettings(dataDir, { ...(readSettings(dataDir) as Settings), channel: 'terminal' });
    await until(() => appliedOf(dataDir).state === 'restart', 20_000, 'needs a restart');
    assert.match(await page('bots'), /更换了接收消息的渠道，重启服务后生效。/);
  });
});
