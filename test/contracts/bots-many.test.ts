// D-116: changing several bots at once. Before saving, it says who will change, who will not and why; each is verified
// separately, the ones that pass switch first, and the rest stay as they were.
// The admin console is real; the model service is a mock in the test process.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, beforeEach, it } from 'node:test';
import { startWeb } from '../../src/brain/index.ts';
import { readSettings, Secrets, type Settings, writeSettings } from '../../src/config/index.ts';
import { configure } from '../support/brain.ts';
import { MockModel } from '../support/mock-model.ts';
import { text } from '../support/web-client.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-bots-many-'));
const db = new DatabaseSync(':memory:');
const [model, other] = [new MockModel({}, []), new MockModel({}, [])];
const [BOX, OWN, GOOGLE] = ['cli_00000000000000b2', 'cli_00000000000000c3', 'cli_00000000000000d4'];
const [SPARE, FAR, CLAUDE] = ['model-00000000000000b2', 'model-00000000000000c3', 'claude'];
const ALL = ['first', BOX, OWN, GOOGLE];
let web: Awaited<ReturnType<typeof startWeb>>;
let was: Settings;

type Fields = Record<string, string | string[]>;
const query = (fields: Fields) =>
  new URLSearchParams(Object.entries(fields).flatMap(([k, v]) => [v].flat().map((x) => [k, x])));
const get = async (path: string) => (await fetch(new URL(path, web.url))).text();
const press = async (action: string, fields: Fields) => {
  const headers = { origin: new URL(web.url).origin, referer: `${web.url}bots` };
  const r = await fetch(new URL(`do/${action}`, web.url), { method: 'POST', headers, body: query(fields) });
  return { at: r.url.replace(web.url, ''), seen: text(await r.text()) };
};
const now = () => readSettings(dataDir) as Settings;
const accounts = () => [now().model?.account, ...(now().bots ?? []).map((b) => (b.model ?? b.direct)?.account)];

before(async () => {
  const feishu = (appId: string) => ({ appId, domain: 'http://127.0.0.1:9' });
  const [url, farUrl] = [await model.start(), await other.start()];
  const key = (name: string, at: string) => ({ type: 'key' as const, name, url: at, auth: 'x-api-key' as const });
  configure(dataDir, {
    modelUrl: url,
    accounts: {
      [SPARE]: key('第二个 Key', url),
      [FAR]: key('别家', farUrl),
      [CLAUDE]: { type: 'claude', name: '团队账号' },
    },
    feishu: feishu('cli_a1b2c3d4e5f60718'),
    bots: [
      { name: '沙箱', feishu: feishu(BOX), model: { account: 'model', name: 'old', effort: 'high' } },
      { name: '直连', feishu: feishu(OWN), direct: { account: CLAUDE } },
      { name: '谷歌', feishu: feishu(GOOGLE), agent: 'antigravity', direct: {} },
    ],
  });
  const secrets = new Secrets(dataDir);
  for (const name of ['model', SPARE, FAR]) secrets.set({ name }, 'k');
  db.exec(`CREATE TABLE setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1')`);
  was = now();
  const runner = { start: () => [], stop: () => false, installed: () => true };
  web = await startWeb({ dataDir, db, secrets }, { runner, catalog: [] });
});
beforeEach(() => {
  writeSettings(dataDir, was);
  model.missing = undefined;
});
after(async () => {
  await web.close();
  model.stop();
  other.stop();
  db.close();
  rmSync(dataDir, { recursive: true });
});

it('before saving, says one by one who will switch, who will not and why; the selection stays on the page', async () => {
  const page = async (account: string, pick = ALL) => get(`bots?${query({ pick, set: 'account', account })}`);
  const key = await page(SPARE);
  assert.match(text(key), /会更换 2 个 ：\S.*、沙箱 模拟服务 → 第二个 Key，模型和其他设置不变/);
  assert.match(text(key), /不更换 2 个 ：直连、谷歌 直连模式不能使用 API Key/);
  assert.match(text(key), /验证并更换 2 个/);
  assert.match(text(key), /添加 API Key 添加后回到这里.*登录新的 [^ ].* 添加后回到这里/);
  assert.match(key, /正在逐个验证，最多 3 分钟/);
  assert.equal(key.match(/name="pick"[^>]* checked/g)?.length, 4);
  assert.equal((await page(SPARE, [BOX])).match(/name="pick"[^>]* checked/g)?.length, 1);

  const claude = text(await page(CLAUDE));
  assert.match(claude, /不更换 2 个 ：\S.*、沙箱 沙箱模式只能使用 API Key/);
  assert.match(claude, /不更换 1 个 ：直连 已在使用该账号/);
  assert.match(claude, /不更换 1 个 ：谷歌 Antigravity 只能使用 Google 账号/);
  assert.doesNotMatch(claude, /验证并更换 \d/, 'no button when nothing would change');
  assert.match(text(await page('machine')), /会更换 1 个 ：直连 团队账号 → 本机的登录/);
  assert.doesNotMatch(await page(SPARE, []), /id="many"/);
  assert.deepEqual(now(), was, 'just looking changes nothing');

  const [box, own, google] = was.bots ?? [];
  const pi = { ...(own as NonNullable<typeof own>), agent: 'pi' as const, direct: {} };
  writeSettings(dataDir, { ...was, bots: [box, pi, google].filter((b) => b !== undefined) });
  assert.match(
    text(await get(`bots?${query({ pick: OWN, set: 'account' })}`)),
    /Pi 始终使用本机的登录，没有可以更换的账号/,
  );
});

it('the ones that pass switch first and the rest stay as they were, with a result for each; retry covers only the failed one', async () => {
  model.missing = 'old';
  const { at, seen } = await press('bots-many', { pick: ALL, set: 'account', account: SPARE });
  assert.equal(at, 'bots', 'the selection is cleared afterwards');
  assert.match(seen, /1 个机器人已更换，其余未更换的原因见下方/);
  assert.match(seen, /更换为「第二个 Key」：完成 1 个，其余 3 个未更改/);
  assert.match(seen, /沙箱 未更换，仍使用「模拟服务」。原因：.* 选择模型 重试 /);
  assert.match(seen, /直连 未更改：直连模式不能使用 API Key/);
  assert.deepEqual(accounts(), [SPARE, 'model', CLAUDE, undefined]);
  assert.doesNotMatch(text(await get('bots')), /更换为「第二个 Key」/, 'the result is shown only once');

  model.missing = undefined;
  assert.match((await press('bots-many', { pick: BOX, set: 'account', account: SPARE })).seen, /1 个机器人已更换。/);
  assert.deepEqual(accounts(), [SPARE, SPARE, CLAUDE, undefined]);
  const box = now().bots?.[0]?.model;
  assert.deepEqual([box?.name, box?.effort], ['old', 'high'], 'the rest stay as before');
});

it("switching to another provider's key: a model is needed too, and nothing changes without one; nothing changes either when it is unclear which bots or what to change to", async () => {
  const far = { pick: ['first', BOX], set: 'account', account: FAR };
  assert.match(text(await get(`bots?${query(far)}`)), /模型名称 用于 \S.*、沙箱：原来的服务商不同/);
  const empty = await press('bots-many', far);
  assert.match(empty.seen, /请填写模型名称/);
  assert.match(
    empty.at,
    /pick=first&pick=cli_00000000000000b2&set=account&account=/,
    'what was selected is still there',
  );
  assert.match((await press('bots-many', { pick: 'cli_0', set: 'account', account: SPARE })).seen, /该机器人不存在/);
  assert.match((await press('bots-many', { pick: BOX, set: 'account', account: 'nope' })).seen, /请选择账号/);
  assert.match((await press('bots-many', { pick: BOX, set: 'model', model: '' })).seen, /请选择或填写模型/);
  assert.match((await press('bots-many', { pick: BOX, set: 'line', line: 'on' })).seen, /请选择开启或关闭/);
  assert.deepEqual(now(), was);

  assert.match((await press('bots-many', { ...far, name: 'cheap' })).seen, /2 个机器人已更换/);
  const { images: _, ...first } = now().model ?? {};
  assert.deepEqual(first, { account: FAR, name: 'cheap' });
  assert.equal(
    now().bots?.[0]?.model?.effort,
    undefined,
    'a new provider sets the thinking effort back to the default',
  );
});

it('changing the model together: the list says who can use it; bots already using it are left alone, and other settings stay', async () => {
  model.lists = { '/v1/models': [{ id: 'near' }, { id: 'old' }] };
  other.lists = { '/v1/models': [{ id: 'near' }, { id: 'only' }] };
  writeSettings(dataDir, { ...was, model: { account: FAR, name: 'near' } });
  const list = text(await get(`part/bots-models?${query({ pick: ['first', BOX] })}`));
  assert.match(list, /请选择 near only（仅 [^沙]+） old（仅 沙箱） /);
  const { seen } = await press('bots-many', { pick: ['first', BOX], set: 'model', model: 'near' });
  assert.match(seen, /未更改：已在使用该模型/);
  const box = now().bots?.[0]?.model;
  assert.deepEqual([box?.account, box?.name, box?.effort], ['model', 'near', 'high']);
});

it('turning the network line on or off together: hidden without a line configured; bots already set that way are left alone', async () => {
  assert.doesNotMatch(await get('bots'), /name="set" value="line"/);
  const line = { proxy: 'http://127.0.0.1:9', exit: { ip: '203.0.113.7', region: 'US' } };
  const [box, ...rest] = was.bots ?? [];
  writeSettings(dataDir, { ...was, line, bots: [{ ...(box as NonNullable<typeof box>), useLine: false }, ...rest] });
  assert.match(await get('bots'), /name="set" value="line"/);
  for (const [to, title] of [
    ['on', '开启'],
    ['off', '关闭'],
  ] as const) {
    const page = await get(`bots?${query({ pick: [BOX, OWN], set: 'line', line: to })}`);
    assert.match(page, new RegExp(`line=${to}[^>]* aria-current="true">${title}<`), 'the selected item');
    assert.match(page, to === 'on' ? /正在逐个验证/ : /正在保存/);
  }
  const { seen } = await press('bots-many', { pick: [BOX, OWN], set: 'line', line: 'off' });
  assert.match(
    seen,
    /关闭网络线路：完成 1 个，其余 1 个未更改 未就绪 沙箱 未更改：已关闭 正常 直连 已关闭，从下一个任务开始生效/,
  );
  assert.deepEqual(
    now().bots?.map((b) => b.useLine),
    [false, false, undefined],
  );
  const on = await press('bots-many', { pick: OWN, set: 'line', line: 'on' });
  assert.match(on.seen, /选中的机器人均未开启/, 'the line does not work, so it is not turned on');
  assert.equal(now().bots?.[1]?.useLine, false);
});
