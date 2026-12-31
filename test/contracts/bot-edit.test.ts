// D-116: editing a bot right in the list: what the menu offers and what a click changes. The admin console is real; the
// model service is a mock in the test process.
// With a real agent, Feishu and a running service, see the scenarios bots-page.test.ts and mode-switch.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, it } from 'node:test';
import { startWeb } from '../../src/brain/index.ts';
import { readSettings, Secrets } from '../../src/config/index.ts';
import { configure } from '../support/brain.ts';
import { MockModel } from '../support/mock-model.ts';
import { text } from '../support/web-client.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-bot-edit-'));
const db = new DatabaseSync(':memory:');
const model = new MockModel({}, []);
const [BOX, FULL, HALF] = ['cli_00000000000000b2', 'cli_00000000000000c3', 'cli_00000000000000d4'];
let web: Awaited<ReturnType<typeof startWeb>>;

const get = async (path: string) => (await fetch(new URL(path, web.url))).text();
const press = async (action: string, body: Record<string, string>) => {
  const headers = { origin: new URL(web.url).origin, referer: `${web.url}bots` };
  const r = await fetch(new URL(`do/${action}`, web.url), { method: 'POST', headers, body: new URLSearchParams(body) });
  return text(await r.text());
};
/** A bot's row in the list. */
const line = async (name: string) =>
  (await get('bots')).split('<tr>').find((x) => x.includes(`<b>${name}</b>`)) as string;

before(async () => {
  const claude = (name: string) => ({ type: 'claude' as const, name });
  const feishu = (appId: string) => ({ appId, domain: 'http://127.0.0.1:9' });
  configure(dataDir, {
    modelUrl: await model.start(),
    accounts: { claude: claude('快用完的'), 'claude-00000000000000b1': claude('还很多的') },
    feishu: feishu('cli_a1b2c3d4e5f60718'),
    bots: [
      { name: '沙箱', feishu: feishu(BOX), model: { account: 'model', name: 'claude-sonnet-5-5' } },
      { name: '快用完', feishu: feishu(FULL), direct: { account: 'claude', dir: dataDir } },
      { name: '还很多', feishu: feishu(HALF), direct: { account: 'claude-00000000000000b1' } },
    ],
  });
  const secrets = new Secrets(dataDir);
  secrets.set({ name: 'model' }, 'k');
  db.exec(`CREATE TABLE setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1');
    CREATE TABLE plan_now (account TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const put = db.prepare('INSERT INTO plan_now VALUES (?, ?)');
  const resetsAt = Date.now() + 3_600_000;
  const plan = (used: number) => JSON.stringify({ at: Date.now(), windows: [{ span: '5h', used, resetsAt }] });
  put.run('claude', plan(0.8));
  put.run('claude-00000000000000b1', plan(0.79));
  const runner = { start: () => [], stop: () => false, installed: () => true };
  web = await startWeb({ dataDir, db, secrets }, { runner, catalog: [] });
});
after(async () => {
  await web.close();
  model.stop();
  db.close();
  rmSync(dataDir, { recursive: true });
});

it('the menu offers only usable accounts, warns when a plan is nearly used up and says when it resets; switching to direct mode states the risks first', async () => {
  const [box, full, half] = [await line('沙箱'), await line('快用完'), await line('还很多')];
  assert.doesNotMatch(box, /快用完的/, 'sandbox mode cannot use an account that signs in');
  assert.doesNotMatch(text(full), /模拟服务/, 'direct mode cannot use an API key');
  assert.match(full, /class="meter warn"/);
  assert.match(text(full), /5 小时 80%，\S+ \S+ 恢复 /);
  assert.match(half, /class="meter "/);
  assert.match(text(half), /5 小时 79% /);
  assert.doesNotMatch(
    text(await get('part/bot-state?bot=')),
    /缺少/,
    'no warning unless a permission is known to be missing',
  );

  const risk = /启用前请确认风险/;
  assert.match(await get(`bots/${BOX}?run=direct`), risk);
  assert.doesNotMatch(await get(`bots/${FULL}?run=sandbox`), risk);
  assert.match(await get(`bots/${FULL}?run=direct`), /name="dir"/);
  assert.doesNotMatch(await get(`bots/${HALF}?run=direct`), /name="dir"/, 'does not ask without shared directories');
});

it('setting up the line from the page for switching to direct mode: filled in for direct mode, and still there after a failed test', async () => {
  const link = /href="(guide\/line[^"]*)"/.exec(await get(`bots/${BOX}?run=direct`))?.[1] as string;
  const page = await get(link.replaceAll('&amp;', '&'));
  assert.match(page, /name="domains"/, 'it must be possible to enter domains that use the line');
  assert.match(page, new RegExp(`name="direct" value="1"><input type="hidden" name="back" value="${BOX}"`));
  assert.doesNotMatch(
    await get('guide/line?back=first'),
    /name="direct" value="1"/,
    'coming from elsewhere, it follows the mode in use',
  );
});

it("changes nothing when it is unclear which bot or what to change to; only changing the first bot marks the first one as verified; the account's own tools have a separate switch (D-119)", async () => {
  const was = readSettings(dataDir);
  const page = async (id: string) => text(await get(`bots/${id}`));
  assert.match(await page(FULL), /使用 Claude 账号自带的工具：开 能使用该机器人的成员/);
  assert.match(await press('bot-account-tools', { bot: FULL, on: '' }), /「快用完」已关闭账号自带的工具/);
  assert.deepEqual(readSettings(dataDir)?.bots?.[1]?.direct, { ...was?.bots?.[1]?.direct, accountTools: false });
  assert.match(await page(FULL), /使用 Claude 账号自带的工具：关/);
  assert.match(await press('bot-account-tools', { bot: FULL, on: '1' }), /已开启账号自带的工具/);
  assert.doesNotMatch(await page(BOX), /账号自带的工具/, 'sandboxed bots do not have it');
  assert.match(await press('bot-account-tools', { bot: BOX, on: '' }), /该机器人不存在/);
  for (const action of ['bot-ask', 'bot-model', 'bot-agent', 'bot-account', 'bot-name'])
    assert.match(
      await press(action, { bot: 'cli_0000000000000000', model: 'x', agent: 'pi' }),
      /该机器人不存在/,
      action,
    );
  assert.equal((await fetch(new URL('part/bot-models?bot=cli_0', web.url))).headers.get('x-done'), 'bots');
  assert.match(await press('bot-model', { bot: BOX, model: '' }), /请选择或填写模型/);
  assert.match(await press('bot-model', { bot: FULL, other: '' }), /请选择或填写模型/);
  assert.deepEqual(readSettings(dataDir), was);

  const passed = () => db.prepare("SELECT 1 FROM setup_marks WHERE key = 'model-ok'").get() !== undefined;
  assert.match(
    await press('bot-model', { bot: BOX, model: 'claude-haiku-5-5' }),
    /「沙箱」的模型已更换为 claude-haiku-5-5/,
  );
  assert.equal(passed(), false);
  assert.match(await press('bot-model', { bot: '', model: 'claude-haiku-5-5' }), /的模型已更换为 claude-haiku-5-5/);
  assert.equal(passed(), true);

  assert.match(await press('bot-agent', { bot: BOX, agent: 'pi' }), /智能体已更换为 Pi/);
  assert.match(await press('bot-model', { bot: BOX, effort: 'minimal' }), /思考强度已改为极低/);
  assert.match(await press('bot-agent', { bot: BOX, agent: 'claude-code' }), /智能体已更换为 Claude Code/);
  assert.equal(
    readSettings(dataDir)?.bots?.[0]?.model?.effort,
    undefined,
    'the new agent has no such level, so back to the default',
  );
});
