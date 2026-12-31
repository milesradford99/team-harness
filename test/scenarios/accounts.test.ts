// Acceptance (D-90, INV-19): accounts are registered on their own, and each bot names the one it uses; bots can share
// one or have their own.
// The service, web page, sandbox and Claude Code are real; Feishu, the model, the sign-in service and the VPN are
// mocks.
// - an older configuration just works: no new sign-in, no key to enter again, and the file does not change until
//   something is edited;
// - a second Claude account signs in and is assigned to one of the direct bots, each with its own credentials; for bots
//   sharing a key, one change covers all;
// - an account in use cannot be deleted, and a cancelled or failed sign-in leaves nothing behind; the terminal can
//   choose the account.
//
// Needs Linux, bubblewrap, socat, ripgrep and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { feishuKey, readSettings, Secrets } from '../../src/config/index.ts';
import { Grants } from '../../src/policy/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, NODE_ARGS, until } from '../support/brain.ts';
import { Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { GOOD_CODE, MockClaudeLogin, SECOND_CODE } from '../support/mock-claude-login.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockLine, VPN_EXIT } from '../support/mock-line.ts';
import { MockModel } from '../support/mock-model.ts';
import { text, WebClient } from '../support/web-client.ts';

const CHAT = 'oc_order_team';
const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const app = (n: string, name: string) => ({ id: `cli_00000000000000${n}`, secret: `secret-${n}`, name });
const CODER = app('b2', '直连助手');
const BOX = app('c3', '沙箱助手');
const PAIR = app('d4', '沙箱二号');
/** The sandboxed helper's own key used to have this name, which became the account's ID after the upgrade. */
const OLD_KEY = 'model-00000000000000c3';
const PAIR_KEY = 'model-00000000000000d4';

const lab = new Lab();
const login = new MockClaudeLogin();
/** The model service used by the sandboxed bots. */
const service = new MockModel(lab.scripts);
let line: MockLine;
let feishu: MockFeishu;
let web: WebClient;
let env: Record<string, string>;
let dataDir = '';
let old = '';

const file = () => readFileSync(join(dataDir, 'config.json'), 'utf8');
const accounts = () => readSettings(dataDir)?.accounts ?? {};
const idOf = (name: string) => Object.entries(accounts()).find(([, a]) => a.name === name)?.[0] as string;
const bot = (b: typeof CODER) => readSettings(dataDir)?.bots?.find((x) => x.feishu.appId === b.id);
const secret = (name: string) => new Secrets(dataDir).get(name);
const page = async (path: string) => text((await web.open(path)).body);
const press = async (action: string, fields = {}) => text((await web.press(action, fields)).body);
const homes = () => readdirSync(dataDir).filter((n) => n.startsWith('claude'));
/** Points this account's model address at the mock model. */
function pointHome(id: string) {
  mkdirSync(join(dataDir, id), { recursive: true, mode: 0o700 });
  const own = { env: { ANTHROPIC_BASE_URL: 'https://model.test' } };
  writeFileSync(join(dataDir, id, 'settings.json'), JSON.stringify(own));
}
const cli = (...words: string[]) =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir, ...words], env);

before(async () => {
  await lab.start('openssl');
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrl, await login.start());
  const serviceUrl = await service.start();
  service.key = 'sk-old';
  feishu = await MockFeishu.start();
  for (const b of [CODER, BOX, PAIR]) feishu.addApp(b);
  feishu.members.set(CHAT, [['ou_ops', '张姐']]);
  dataDir = lab.dir('ac-');
  const at = ({ id, name }: typeof CODER) => ({ name, feishu: { appId: id, domain: feishu.url } });
  const model = { url: serviceUrl, name: 'cheap', auth: 'x-api-key' };
  // As written by the previous version.
  old = JSON.stringify({
    ...{ channel: 'feishu', feishu: { appId: APP_ID, domain: feishu.url }, direct: { login: 'own' } },
    line: { proxy: line.proxy, exit: VPN_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
    bots: [
      { ...at(CODER), direct: { login: 'own' } },
      { ...at(BOX), model, useLine: false },
      { ...at(PAIR), model: { ...model, url: lab.modelUrl }, useLine: false },
    ],
  });
  writeFileSync(join(dataDir, 'config.json'), old, { mode: 0o600 });
  writeSecrets(dataDir, {
    ...{ feishu: APP_SECRET, [OLD_KEY]: 'sk-old', [PAIR_KEY]: 'sk-pair' },
    ...Object.fromEntries([CODER, BOX, PAIR].map((b) => [feishuKey(b.id), b.secret])),
  });
  setupAccess(dataDir, [], ['admin add feishu:on_ops']);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  for (const b of [BOX, PAIR]) new Grants(db, 'test').useBot(`feishu:${CHAT}`, b.id, true);
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  pointHome('claude');
  env = { HOME: lab.dir('home-'), PATH: agentPath(lab), NODE_EXTRA_CA_CERTS: line.caFile };
  const args = [...NODE_ARGS, '--import', PRELOAD, CLI, '--data-dir', dataDir];
  web = await WebClient.start(process.execPath, args, { ...env, TH_TEST_FEISHU: feishu.url });
});

after(async () => {
  await web?.stop();
  feishu?.close();
  login.stop();
  await lab.killBrains();
  await service.stop();
  await line?.stop();
  await lab.close();
});

describe('accounts', { timeout: 300_000 }, () => {
  it('an older configuration: the sign-in and each key become accounts that say who uses them; just looking does not change the file', async () => {
    const seen = await page('accounts');
    assert.match(seen, /Claude 账号 .*第一个机器人、直连助手/);
    assert.match(seen, /API Key 127\.0\.0\.1:\d+ 沙箱助手 已保存/);
    assert.deepEqual(Object.keys(accounts()).sort(), ['claude', OLD_KEY, PAIR_KEY]);
    assert.equal(file(), old);
    assert.ok(!existsSync(join(dataDir, 'config.before-accounts.json')));
    // Signing in again under Accounts serves both bots.
    await web.open('accounts/claude');
    await web.press('account-login', { account: 'claude' });
    assert.match(await press('account-code', { code: GOOD_CODE }), /Claude 账号已登录/);
    for (const id of ['first', CODER.id]) assert.match(await page(`bots/${id}`), /Claude 账号/);
    assert.match(text(await web.part('account-login?account=claude')), /bot@example\.com/);
  });

  it('signing in to a second Claude account: cancelling leaves nothing, it is registered only once signed in, and the first is not affected', async () => {
    await web.open('accounts/add?type=claude');
    assert.match(await press('account-login-add', { title: 'Claude 账号' }), /已被使用/);
    assert.match(await press('account-login-add', { title: '二号' }), /登录 Claude 账号.*授权码/);
    assert.equal(homes().length, 2);
    await web.press('account-cancel');
    await until(() => homes().length === 1, 10_000, 'the directory of the cancelled sign-in is cleaned up');
    assert.equal(Object.keys(accounts()).length, 3);

    await web.open('accounts/add?type=claude');
    await web.press('account-login-add', { title: '二号' });
    assert.match(await press('account-code', { code: SECOND_CODE }), /账号已添加/);
    assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'config.before-accounts.json'), 'utf8')), JSON.parse(old));
    assert.match(web.at, /^accounts\/claude-[0-9a-f]{16}$/);
    assert.match(text(await web.part(`account-login?account=${idOf('二号')}`)), /second@example\.com/);
    assert.match(text(await web.part('account-login?account=claude')), /bot@example\.com/);
  });

  it('a direct bot changes to the second account: the other bots stay, and an account in use cannot be deleted', async () => {
    const id = idOf('二号');
    pointHome(id);
    await web.open(`bots/${CODER.id}?run=direct`);
    const fill = { bot: CODER.id, agent: 'claude-code', model: '' };
    assert.match(await press('bot-direct', { ...fill, account: OLD_KEY }), /该账号不存在/);
    assert.match(await press('bot-direct', { ...fill, account: id }), /智能体验证通过.*二号/);
    assert.deepEqual([bot(CODER)?.direct, readSettings(dataDir)?.direct], [{ account: id }, { account: 'claude' }]);
    await web.open(`accounts/${id}`);
    assert.match(await press('account-drop', { account: id }), /机器人「直连助手」正在使用该账号/);
    assert.ok(existsSync(join(dataDir, id, '.credentials.json')));
  });

  it('INV-19: for bots sharing a key, one change covers all; a key that fails is not saved, and keys go only to their own address', async () => {
    await web.open(`bots/${PAIR.id}?run=sandbox`);
    const fill = { bot: PAIR.id, agent: 'claude-code', name: 'cheap' };
    const before = lab.mock.requests.length;
    assert.match(await press('bot-sandbox', { ...fill, account: 'claude' }), /该账号不存在/);
    assert.match(await press('bot-sandbox', { ...fill, account: OLD_KEY }), /模型 cheap 验证通过/);
    assert.deepEqual([bot(PAIR)?.model?.account, bot(BOX)?.model?.account], [OLD_KEY, OLD_KEY]);

    service.key = 'sk-new';
    await web.open(`accounts/${OLD_KEY}`);
    const change = { account: OLD_KEY, name: 'cheap' };
    assert.match(await press('account-key', { ...change, key: 'sk-bad' }), /API Key 未更换。API Key 无效/);
    assert.equal(secret(OLD_KEY), 'sk-old');
    assert.match(await press('account-key', { ...change, key: 'sk-new' }), /API Key 已更换/);
    assert.equal(secret(OLD_KEY), 'sk-new');
    assert.equal(lab.mock.requests.length, before, 'not sent to another service');
    // The address cannot change along with the key: another address is another account.
    await web.press('account-key', { ...change, key: 'sk-new', url: lab.modelUrl });
    assert.equal(lab.mock.requests.length, before);
  });

  it('after the start each uses its own: the two direct ones carry their own credentials, and the two sandboxed ones the same key', async () => {
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir];
    const brain = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    await until(() => feishu.connections === 4, 60_000, 'all connected to Feishu').catch((e: Error) => {
      throw new Error(`${e.message}\n${brain.errors}`);
    });
    const ask = async (words: string, b: string) => {
      const said = feishu.say({ chat: CHAT, user: 'ou_ops', text: words, mention: true, bots: [b] });
      const topic = said.message.thread_id as string;
      const got = () => feishu.readable(topic).some((c) => c.includes(`收到「`) && c.includes(words));
      await until(got, 60_000, words).catch((e: Error) => {
        throw new Error(`${e.message}\n${feishu.readable(topic).join('\n')}\n${brain.errors}`);
      });
    };
    const sentBy = (m: MockModel, words: string) => m.requests.filter((r) => r.raw?.includes(words)).at(-1)?.headers;
    await ask('第一个来答', APP_ID);
    await ask('直连助手来答', CODER.id);
    await ask('沙箱助手来答', BOX.id);
    await ask('沙箱二号来答', PAIR.id);
    assert.equal(sentBy(lab.mock, '第一个来答')?.authorization, 'Bearer sk-ant-oat01-authorization_code');
    assert.equal(sentBy(lab.mock, '直连助手来答')?.authorization, 'Bearer sk-ant-oat01-second');
    for (const words of ['沙箱助手来答', '沙箱二号来答']) assert.equal(sentBy(service, words)?.['x-api-key'], 'sk-new');
    brain.kill('SIGTERM');
    await brain.exited;
  });

  it('with several accounts, the terminal must say which one, by name or ID', async () => {
    const none = await cli('claude', 'auth', 'status', '--text');
    assert.match(none.stderr, /有多个 Claude 账号：Claude 账号、二号。.*--account/);
    assert.match((await cli('--account', '二号', 'claude', 'auth', 'status', '--text')).stdout, /second@example\.com/);
    assert.match((await cli('--account', 'claude', 'claude', 'auth', 'status', '--text')).stdout, /bot@example\.com/);
  });

  it('an account no bot uses can be deleted, credentials included; renaming does not affect assignments', async () => {
    const id = idOf('二号');
    await web.open(`accounts/${id}`);
    assert.match(await press('account-name', { account: id, title: '备用' }), /名称已保存/);
    assert.equal(bot(CODER)?.direct?.account, id);
    await web.open(`bots/${CODER.id}?run=direct`);
    await web.press('bot-direct', { bot: CODER.id, agent: 'claude-code', model: '', account: 'claude' });
    assert.equal(bot(CODER)?.direct?.account, 'claude');
    await web.open(`accounts/${id}`);
    assert.match(await press('account-drop', { account: id }), /账号「备用」已删除/);
    assert.deepEqual([homes(), accounts()[id]], [['claude'], undefined]);
  });

  it('changing several at once (D-116): after signing in to a new account, back to the selected ones, and both direct bots switch together; an account without a sign-in is not switched to', async () => {
    const pick = ['first', CODER.id, BOX.id];
    const direct = () => [readSettings(dataDir)?.direct?.account, bot(CODER)?.direct?.account];
    const box = bot(BOX);
    await web.open(`accounts/add?type=claude&for=${pick.join()}`);
    await web.press('account-login-add', { type: 'claude', title: '三号', for: pick.join() });
    const back = await press('account-code', { code: SECOND_CODE });
    const id = idOf('三号');
    assert.match(web.at, new RegExp(`^bots\\?pick=first&.*&set=account&account=${id}`));
    assert.match(back, /会更换 2 个 ：.*直连助手 .*不更换 1 个 ：沙箱助手 沙箱模式只能使用 API Key/);
    pointHome(id);
    assert.match(await press('bots-many', { pick, set: 'account', account: id }), /2 个机器人已更换。/);
    assert.deepEqual([direct(), bot(BOX)], [[id, id], box]);

    await press('bots-many', { pick, set: 'account', account: 'claude' });
    await web.press('account-logout', { account: id });
    const seen = await press('bots-many', { pick, set: 'account', account: id });
    assert.match(seen, /账号「三号」尚未登录，机器人均未更换/);
    assert.equal(web.at, `accounts/${id}`, 'where one can sign in');
    assert.deepEqual(direct(), ['claude', 'claude']);
  });

  it('adding an API key from the selected bots: remembered across a change of type, and brings them back afterwards; for unknown ones, just the account', async () => {
    const add = (await web.open(`accounts/add?type=key&for=${BOX.id}`)).body;
    assert.match(add, new RegExp(`name="for" value="${BOX.id}"`));
    assert.match(add, new RegExp(`accounts/add\\?type=claude&(amp;)?for=${BOX.id}`));
    const url = (accounts()[OLD_KEY] as { url: string }).url;
    const fill = { type: 'key', with: 'other', url, name: 'cheap', auth: 'x-api-key', key: 'sk-new' };
    await press('account-key-add', { ...fill, for: BOX.id });
    assert.equal(web.at, `bots?pick=${BOX.id}&set=account&account=${OLD_KEY}#many`);
    await press('account-key-add', { ...fill, for: 'https://other.example' });
    assert.equal(web.at, `accounts/${OLD_KEY}`);
  });
});
