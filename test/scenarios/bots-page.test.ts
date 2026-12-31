// Acceptance (D-88): adding, editing and deleting bots in the admin console. The team-harness page is real; Feishu, the
// model and Claude Code's service are mocks.
// - bots can be added with one click or with credentials typed in; a new one starts with the first one's settings and
//   shares its account, and editing one does not affect another (D-90);
// - nothing is saved until it passes verification; another provider needs its own key, and one provider's key is never
//   sent to another (INV-19);
// - switching to direct mode states the cost first, and only authorized members can use a direct bot;
// - groups are enabled per bot; deleting a bot removes its App Secret and its record of enabled groups.
//
// Needs Linux, and cannot run as root.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { feishuKey, readSettings, Secrets } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockModel } from '../support/mock-model.ts';
import { text, WebClient } from '../support/web-client.ts';

const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const CHAT = 'oc_order_team';
const PARTNER = 'oc_partner';
const CODER = { id: 'cli_00000000000000b2', secret: 'coder-secret', name: '代码助手' };
const SAVER = { id: 'cli_00000000000000c3', secret: 'saver-secret', name: '省钱助手' };
const KEYS = { first: 'sk-first', other: 'sk-other' };

const lab = new Lab([], { inMemory: true });
/** Another model service. */
const other = new MockModel(lab.scripts);
let otherUrl = '';
let feishu: MockFeishu;
let web: WebClient;
let dataDir = '';

const bots = () => readSettings(dataDir)?.bots ?? [];
const accounts = () => readSettings(dataDir)?.accounts ?? {};
const secret = (name: string) => new Secrets(dataDir).get(name);
const page = async (path: string) => text((await web.open(path)).body);
const uses = () => rows(dataDir, "SELECT subject, object FROM relations WHERE relation = 'uses'");

before(async () => {
  await lab.start();
  otherUrl = await other.start();
  [lab.mock.key, other.key] = [KEYS.first, KEYS.other];
  [lab.mock.images, other.images] = ['see', 'see'];
  feishu = await MockFeishu.start();
  feishu.addApp(CODER);
  feishu.addApp(SAVER);
  feishu.names.set(PARTNER, '供应商联调');
  feishu.members.set(PARTNER, [['ou_ops', '张姐']]);
  feishu.external.add(PARTNER);
  feishu.names.set(CHAT, '订单组');
  feishu.members.set(CHAT, [['ou_ops', '张姐']]);
  dataDir = lab.dir('bp-');
  configure(dataDir, { modelUrl: lab.modelUrl, feishu: { appId: APP_ID } });
  writeSecrets(dataDir, { feishu: APP_SECRET, model: KEYS.first });
  setupAccess(dataDir, [], ['admin add feishu:on_ops', `open feishu:${CHAT}`]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  web = await WebClient.start(process.execPath, [...NODE_ARGS, '--import', PRELOAD, CLI, '--data-dir', dataDir], {
    TH_TEST_FEISHU: feishu.url,
    PATH: agentPath(lab),
    ANTHROPIC_BASE_URL: lab.modelUrl,
    ANTHROPIC_API_KEY: KEYS.first,
  });
});

after(async () => {
  await web?.stop();
  await other.stop();
  feishu?.close();
  await lab.close();
});

describe('the bots page of the admin console', { timeout: 300_000 }, () => {
  it('finding the cause: for an external group it says the bot will not respond, and offers no Enable button', async () => {
    await web.part('groups');
    const at = (group: string) => web.open(`why?who=feishu:on_ops&group=feishu:${group}`);
    const partner = (await at(PARTNER)).body;
    assert.match(text(partner), /「供应商联调」是外部群组 机器人不会响应包含外部成员的群组/);
    assert.doesNotMatch(partner, /do\/group-open/);
    assert.match(text((await at(CHAT)).body), /群组「订单组」已启用/);
  });

  it("a name and one confirmation in Feishu add a bot; it starts with the first one's settings and shares its account", async () => {
    assert.match(await page('bots'), /第一个机器人 .*沙箱模式/);
    await web.open('bots/add');
    assert.match(text((await web.press('bot-new', { name: '' })).body), /请填写机器人名称/);
    await web.press('bot-new', { name: CODER.name });
    feishu.admin.next(CODER);
    feishu.admin.confirmedBy = 'ou_ops';
    const seen = text((await web.moved('bot-link')).body);
    assert.equal(web.at, `bots/${CODER.id}`);
    assert.match(seen, /名称 代码助手 .*智能体 Claude Code .*运行模式：沙箱模式/);
    assert.deepEqual(bots()[0]?.model, readSettings(dataDir)?.model);
    assert.equal(secret(feishuKey(CODER.id)), CODER.secret);
    assert.match(text(await web.part(`bot-feishu?bot=${CODER.id}`)), /已连接/);
    const [scope = ''] = feishu.admin.scopes;
    feishu.admin.scopes.delete(scope);
    assert.match(
      text(await web.part(`bot-state?bot=${CODER.id}`)),
      /缺少 1 项权限 一键补充/,
      'visible without opening the settings page',
    );
    feishu.admin.scopes.add(scope);
    assert.match(await page('bots'), /代码助手/);
    assert.match(text((await web.press('bot-new', { name: CODER.name })).body), /已被使用/);
  });

  it("typing in the app's credentials: a duplicate app or a wrong Secret is not saved", async () => {
    await web.open('bots/add');
    const again = await web.press('bot-manual', { name: SAVER.name, app: APP_ID, secret: APP_SECRET });
    assert.match(text(again.body), /重复，每个机器人需要使用不同的应用/);
    const wrong = await web.press('bot-manual', { name: SAVER.name, app: SAVER.id, secret: 'wrong' });
    assert.match(text(wrong.body), /配置未保存，无法连接飞书/);
    assert.equal(bots().length, 1);
    await web.press('bot-manual', { name: SAVER.name, app: SAVER.id, secret: SAVER.secret });
    assert.equal(web.at, `bots/${SAVER.id}`);
    assert.equal(bots().length, 2);
  });

  it('INV-19: another model service needs its own key, the old key is not sent there, and only this bot changes', async () => {
    const fill = {
      bot: SAVER.id,
      agent: 'claude-code',
      with: 'other',
      url: otherUrl,
      name: 'cheap',
      auth: 'x-api-key',
    };
    await web.open(`bots/${SAVER.id}?run=sandbox&with=other`);
    const none = await web.press('bot-sandbox', fill);
    assert.match(text(none.body), /请填写该服务商的 API Key/);
    const wrong = await web.press('bot-sandbox', { ...fill, key: 'wrong' });
    assert.match(text(wrong.body), /配置未保存。API Key 无效/);
    assert.ok(!wrong.body.includes('wrong'), 'the key is not put back on the page');
    assert.equal(bots()[1]?.model?.account, 'model', 'it did not pass, so the old one stays');
    assert.deepEqual(Object.keys(accounts()), ['model'], 'an account that did not pass is not registered');
    const seen = text((await web.press('bot-sandbox', { ...fill, key: KEYS.other })).body);
    assert.match(seen, /模型 cheap 验证通过/);
    assert.equal(bots()[1]?.model?.name, 'cheap');
    const id = bots()[1]?.model?.account as string;
    assert.deepEqual(accounts()[id], { type: 'key', name: new URL(otherUrl).host, url: otherUrl, auth: 'x-api-key' });
    assert.deepEqual([secret('model'), secret(id)], [KEYS.first, KEYS.other]);
    assert.deepEqual([readSettings(dataDir)?.model?.account, bots()[0]?.model?.account], ['model', 'model']);
  });

  it('editing right in the list (D-116): the first works like the rest, and only the clicked item changes; a failure changes nothing and says which bot', async () => {
    const was = readFileSync(join(dataDir, 'config.json'), 'utf8');
    const first = () => readSettings(dataDir);
    const others = bots();
    const SAME = 'model-00000000000000b2';
    const same = { type: 'key' as const, name: '第二个 Key', url: lab.modelUrl, auth: 'x-api-key' as const };
    writeFileSync(
      join(dataDir, 'config.json'),
      JSON.stringify({ ...JSON.parse(was), accounts: { ...accounts(), [SAME]: same } }),
    );
    writeSecrets(dataDir, { [SAME]: KEYS.first });
    const { body } = await web.open('bots');
    assert.match(
      body,
      new RegExp(`<button class="it" name="account" value="${SAME}">`),
      'another key of the same provider switches on selection',
    );
    assert.match(body, /href="bots\/first\?run=sandbox&(amp;)?account=[^"]+"/, "another provider's needs a model too");

    const moved = await web.press('bot-account', { bot: '', account: SAME });
    assert.equal(web.at, 'bots', 'stays on the list');
    assert.match(text(moved.body), /机器人「第一个机器人」的账号已更换为「第二个 Key」，验证通过。/);
    assert.deepEqual(first()?.model, { ...JSON.parse(was).model, account: SAME, images: first()?.model?.images });
    lab.mock.missing = 'gone';
    const gone = await web.press('bot-model', { bot: CODER.id, model: 'gone' });
    assert.match(text(gone.body), /机器人「代码助手」的模型未更换。/);
    assert.deepEqual(bots(), others, 'it did not pass, and the rest do not change either');
    lab.mock.missing = undefined;
    assert.match(text((await web.press('bot-agent', { bot: '', agent: 'pi' })).body), /已更换为 Pi，验证通过/);
    assert.equal(first()?.agent, 'pi');
    assert.match(text((await web.press('bot-agent', { bot: '', agent: 'antigravity' })).body), /智能体未更换。/);
    assert.equal(first()?.agent, 'pi');
    assert.match(
      text((await web.press('bot-model', { model: 'x' })).body),
      /该机器人不存在/,
      'nothing changes without saying which one',
    );

    await web.press('bot-name', { bot: '', title: '总助手' });
    assert.match(await page('bots'), /总助手 .*代码助手/);
    assert.match(text((await web.press('bot-name', { bot: CODER.id, title: '总助手' })).body), /已被使用/);
    await web.press('bot-name', { bot: '', title: '第一个机器人' });
    writeFileSync(join(dataDir, 'config.json'), was);
  });

  it('switching to direct mode: states the cost first; switches only after verification and keeps the account; members can be authorized on the Members page', async () => {
    const warned = await page(`bots/${CODER.id}?run=direct`);
    assert.match(warned, /没有沙箱和审批.*能够读取 Team Harness 保存的全部凭据/);
    assert.doesNotMatch(await page('people/feishu%3Aon_ops'), /直连的机器人/);
    const seen = await web.press('bot-direct', { bot: CODER.id, agent: 'claude-code', account: 'machine', model: '' });
    assert.match(text(seen.body), /智能体验证通过。.*直连模式/);
    assert.deepEqual(bots()[0]?.direct, {});
    assert.equal(readSettings(dataDir)?.direct, undefined, 'the first bot is still sandboxed');
    assert.match(await page('people/feishu%3Aon_ops'), /直连的机器人没有沙箱和审批/);
    assert.match(await page('approvals'), /审批/, 'there are still sandboxed bots, so approvals stay');
  });

  it('INV-04: groups are enabled per bot, and direct bots need no enabling; disabling one does not affect the others', async () => {
    const list = text(await web.part('groups'));
    assert.doesNotMatch(list, /无法读取群组列表/);
    assert.match(list, /第一个机器人 已启用 代码助手 可用 省钱助手 未启用/);
    await web.open(`groups/feishu:${CHAT}`);
    await web.press('group-open', { group: CHAT, bot: SAVER.id });
    assert.deepEqual(
      uses().map((u) => ({ ...u })),
      [{ subject: `group:feishu:${CHAT}`, object: `bot:${SAVER.id}` }],
    );
    assert.match(text(await web.part(`bot-groups?bot=${SAVER.id}`)), /订单组 已启用/);
    await web.press('group-close', { group: CHAT, bot: SAVER.id });
    assert.match(text(await web.part('groups')), /第一个机器人 已启用 代码助手 可用 省钱助手 未启用/);
    await web.press('group-open', { group: CHAT, bot: SAVER.id });
  });

  it('the self-check covers each bot by name; when something can be fixed right there, the button is for that bot (D-117)', async () => {
    other.key = 'changed';
    const before = other.requests.length;
    const [scope, account] = ['cardkit:card:write', bots()[1]?.model?.account as string];
    const key = secret(account) as string;
    feishu.admin.scopes.delete(scope);
    new Secrets(dataDir).remove(account);
    const raw = await web.part('checks');
    feishu.admin.scopes.add(scope);
    writeSecrets(dataDir, { [account]: key });
    const item = (said: RegExp) => raw.split('<li>').find((x) => said.test(x)) ?? '';
    const lacks = item(/机器人「省钱助手」：飞书缺少权限 cardkit/);
    assert.match(lacks, new RegExp(`do/bot-ask[\\s\\S]*value="${SAVER.id}"[\\s\\S]*重新授权`));
    assert.match(item(/第一个机器人：飞书缺少权限/), /name="bot" value=""/);
    const none = item(/机器人「省钱助手」：无法使用模型：缺少 API Key/);
    assert.match(none, new RegExp(`do/account-key[\\s\\S]*value="${account}"[\\s\\S]*value="cheap"`));
    assert.doesNotMatch(raw, /运行 team-harness/, 'already in the admin console');
    const list = text(await web.part('checks'));
    assert.match(list, /机器人「省钱助手」：模型 cheap 已配置/);
    assert.match(list, /机器人「代码助手」：.*直连模式没有沙箱和审批/);
    assert.equal(other.requests.length, before, 'opening the page does not ask the model (D-104)');
    await web.open('status');
    const asked = text((await web.press('models-ask')).body);
    other.key = KEYS.other;
    assert.match(asked, /机器人「省钱助手」：无法使用模型/, 'asks only when Verify is clicked, and says which one');
  });

  it('renaming loses no other settings', async () => {
    const before = bots()[1];
    await web.open(`bots/${SAVER.id}`);
    assert.match(text((await web.press('bot-name', { bot: SAVER.id, title: '省钱二号' })).body), /名称已保存/);
    assert.deepEqual(bots()[1], { ...before, name: '省钱二号' });
    await web.press('bot-name', { bot: SAVER.id, title: SAVER.name });
  });

  it('when the first bot is direct, it says beforehand that the new one will be too, and creates it only after confirmation', async () => {
    const file = join(dataDir, 'config.json');
    const was = readFileSync(file, 'utf8');
    const { model: _, ...rest } = JSON.parse(was);
    writeFileSync(file, JSON.stringify({ ...rest, direct: {} }));
    assert.match(await page('bots/add'), /沿用直连模式。.*没有沙箱和审批.*确认风险并创建飞书应用/);
    writeFileSync(file, was);
    assert.doesNotMatch(await page('bots/add'), /确认风险/);
  });

  it('deleting: the App Secret and the enabled groups go too; accounts and other bots stay', async () => {
    await web.open(`bots/${SAVER.id}`);
    assert.match(text((await web.press('bot-drop', { bot: SAVER.id })).body), /已删除。/);
    assert.deepEqual(
      bots().map((b) => b.name),
      [CODER.name],
    );
    assert.deepEqual(uses(), []);
    assert.equal(secret(feishuKey(SAVER.id)), undefined);
    assert.equal(Object.keys(accounts()).length, 2);
    assert.equal(secret('model'), KEYS.first);
    assert.equal((await web.open(`bots/${SAVER.id}`)).status, 404);
  });

  it('choosing groups while adding (D-116): joins and enables them at once; says why one failed, to retry after turning on a setting', async () => {
    const TESTER = { id: 'cli_00000000000000e5', secret: 'tester-secret', name: '测试助手' };
    const [GATED, LATER] = ['oc_gated', 'oc_later'];
    for (const [id, name] of [
      [GATED, '要审批的群'],
      [LATER, '以后再说'],
    ] as const) {
      feishu.members.set(id, [['ou_ops', '张姐']]);
      feishu.names.set(id, name);
    }
    for (const id of [CHAT, GATED, LATER]) feishu.botsIn.set(id, [APP_ID]);
    feishu.quirks.approvals.add(GATED);
    feishu.addApp(TESTER);
    const inside = (id: string) => feishu.botsIn.get(id)?.includes(TESTER.id);
    const opened = () => uses().map((u) => u.subject);

    const list = await web.part('bot-add-groups');
    assert.match(list, new RegExp(`name="group" value="${CHAT}">`));
    assert.match(list, new RegExp(`value="${PARTNER}" disabled`), 'external groups cannot be chosen');
    await web.open('bots/add');
    const again = await web.press('bot-new', { name: CODER.name, group: [CHAT, GATED] });
    assert.match(
      again.body,
      new RegExp(`bot-add-groups\\?on=${CHAT}%2C${GATED}`),
      'the name did not pass, and the chosen groups are still there',
    );
    await web.press('bot-new', { name: TESTER.name, group: [CHAT, GATED, PARTNER] });
    feishu.admin.next(TESTER);
    feishu.admin.confirmedBy = 'ou_ops';
    const seen = text((await web.moved('bot-link')).body);
    assert.equal(web.at, `bots/${TESTER.id}`);
    assert.match(seen, /已添加。已加入「订单组」并启用。/);
    assert.match(seen, /未能加入「要审批的群」：该群组开启了进群审批/);
    assert.match(seen, /未能加入「供应商联调」：外部群组/);
    assert.deepEqual([inside(CHAT), inside(GATED), inside(PARTNER)], [true, false, undefined]);
    assert.deepEqual(opened(), [`group:feishu:${CHAT}`], 'a group it could not join is not enabled');

    const part = await web.part(`bot-groups?bot=${TESTER.id}`);
    assert.match(text(part), /订单组 已启用/);
    assert.match(text(part), /以后再说 机器人不在群组中，打开时自动加入/);
    assert.match(part, /do\/group-join/);
    feishu.quirks.approvals.delete(GATED);
    const joined = await web.press('group-join', { group: GATED, bot: TESTER.id });
    assert.match(text(joined.body), /已加入「要审批的群」并启用/);
    assert.equal(inside(GATED), true);
    assert.deepEqual(opened().sort(), [`group:feishu:${GATED}`, `group:feishu:${CHAT}`].sort());
    const nowhere = await web.press('group-join', { group: 'oc_nowhere', bot: TESTER.id });
    assert.match(text(nowhere.body), /没有机器人在该群组中/);
    assert.equal(opened().length, 2);
  });

  it('groups can be chosen with typed-in credentials too; a direct bot works once it has joined, with no record of enabling', async () => {
    const DIRECT = { id: 'cli_00000000000000f6', secret: 'direct-secret', name: '直连二号' };
    feishu.addApp(DIRECT);
    const file = join(dataDir, 'config.json');
    const was = readFileSync(file, 'utf8');
    const { model: _, ...rest } = JSON.parse(was);
    writeFileSync(file, JSON.stringify({ ...rest, direct: {} }));
    const count = uses().length;
    await web.open('bots/add');
    const fill = { name: DIRECT.name, app: DIRECT.id, secret: DIRECT.secret, group: CHAT };
    const seen = text((await web.press('bot-manual', fill)).body);
    assert.match(seen, /已添加。已加入「订单组」，授权成员可以使用。/);
    assert.ok(feishu.botsIn.get(CHAT)?.includes(DIRECT.id));
    assert.equal(uses().length, count);
    writeFileSync(file, was);
  });
});
