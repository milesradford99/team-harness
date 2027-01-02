// Acceptance (D-101, D-103): in the admin console, an admin sees every scheduled task and can run, stop, delete or move
// it, withdraw its permissions and change its bot and model, but not its content. The team-harness page is real; Feishu
// is a mock.
// How the service carries out the requests written there is in test/contracts/schedule.test.ts.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Grants } from '../../src/policy/index.ts';
import { ScheduleStore, type Spec } from '../../src/session/index.ts';
import { CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { schedules } from '../support/demo-schedules.ts';
import { Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { text, WebClient } from '../support/web-client.ts';

const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const [TEAM, HALL, PARTNER, SALES] = ['oc_order_team', 'oc_hall', 'oc_partner', 'oc_sales'];
const PEOPLE: [string, string][] = ['张姐', '李雷', '韩梅', '<b>王芳</b>'].map((n, i) => [`on_p${i}`, n]);

const lab = new Lab([], { inMemory: true });
let feishu: MockFeishu;
let web: WebClient;
let dataDir = '';
const page = async (path: string) => text((await web.open(path)).body);
const wishes = () => rows(dataDir, 'SELECT schedule_id AS id, what FROM schedule_wishes ORDER BY at');

before(async () => {
  await lab.start();
  feishu = await MockFeishu.start();
  for (const [id, name] of [
    [TEAM, '订单组'],
    [HALL, '团队公共群'],
    [PARTNER, '供应商联调'],
    [SALES, '销售组'],
  ] as const) {
    feishu.names.set(id, name);
    feishu.members.set(id, [['ou_p0', '张姐']]);
  }
  feishu.external.add(PARTNER);
  dataDir = lab.dir('sw-');
  configure(dataDir, { modelUrl: lab.modelUrl, feishu: { appId: APP_ID } });
  writeSecrets(dataDir, { feishu: APP_SECRET });
  setupAccess(dataDir, [], ['admin add feishu:on_p0', `open feishu:${TEAM}`, `open feishu:${HALL}`]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  schedules(db, PEOPLE, [TEAM, HALL], HALL);
  // The third was set up through the second bot; the sales group has a tool of its own.
  db.exec("UPDATE schedules SET body_json = json_set(body_json, '$.home.bot', 'cli_helper') WHERE id = 3");
  const grants = new Grants(db, 'cli:test');
  grants.open(`feishu:${SALES}`);
  grants.registerTools([{ name: 'crm', level: 'named' }]);
  grants.letUse(`feishu:${SALES}`, 'crm', true);
  db.close();
  web = await WebClient.start(process.execPath, [...NODE_ARGS, '--import', PRELOAD, CLI, '--data-dir', dataDir], {
    TH_TEST_FEISHU: feishu.url,
  });
});
after(async () => {
  await web?.stop();
  feishu?.close();
  await lab.close();
});

it("the ones that need attention come first with the reason, and are in the overview's To do too; names written by colleagues are only text", async () => {
  const list = await web.open('schedules');
  assert.match(text(list.body), /依赖升级.*批准后开始.*等待批准.*退款对账.*已自动暂停.*连续 3 次运行失败.*已启用/);
  assert.ok(!list.body.includes('<b>王芳</b>'));
  assert.match(await page('schedules?state=paused'), /退款对账.*共 1 条/);
  const home = await page('');
  assert.match(home, /定时任务「依赖升级」申请写入权限/);
  assert.match(home, /定时任务「退款对账」已自动暂停 .*王芳.* 安排.*连续 3 次运行失败.* 恢复/);
  assert.ok(!(await web.open('')).body.includes('<b>王芳</b>'));
});

it("the details show the content, permissions and every run; a run opens its session, titled with the task's name", async () => {
  const one = await web.open('schedules/1');
  assert.match(
    text(one.body),
    /每日提交汇总.*按人分组.*每次都发送.*github\/acme\/coupon.*批准给该定时任务.*共 14 次提交.*上一次运行还没有结束.*已跳过/,
  );
  const link = /href="(sessions\/[^"#]+)#/.exec(one.body)?.[1] ?? '';
  assert.match(await page(link), /每日提交汇总.*定时任务 ?「每日提交汇总」 ?自动运行/);
  assert.match(await page('sessions'), /每日提交汇总/);
  // One that waits for messages stays where they are posted, and has no next time (D-135).
  assert.match(one.body, /value="move"/);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  const store = new ScheduleStore(db);
  const spec = store.get(1)?.spec as Spec;
  const on = { from: { id: 'app:x', name: '行情助手' }, words: ['急涨'], max: 5 };
  store.set(1, { spec: { ...spec, when: { on, zone: 'UTC' } } });
  const waits = (await web.open('schedules/1')).body;
  assert.match(text(waits), /收到匹配的消息时.*行情助手.*急涨/);
  assert.doesNotMatch(waits, /value="(move|run)"/);
  store.set(1, { spec });
  db.close();
  // Only the person who set it up can change the content and time, so the console has no such form.
  assert.doesNotMatch(one.body, /<textarea|do\/schedule-(resume|edit)|value="resume"/);
});

it('INV-15: pause, move and delete only write a request and do not change the task directly; any other action has no effect', async () => {
  await web.open('schedules/1');
  for (const what of ['resume', 'edit'])
    assert.match(text((await web.press('schedule-wish', { id: '1', what })).body), /不存在/);
  assert.deepEqual(wishes(), []);
  await web.open('schedules/1');
  const seen = await web.press('schedule-wish', { id: '1', what: 'pause' });
  assert.match(text(seen.body), /即将暂停.*正在暂停/);
  await web.open('schedules/3');
  assert.match(await page('schedules/3'), /需要安排人 .*本人同意/);
  await web.press('schedule-wish', { id: '3', what: 'move' });
  assert.deepEqual(
    wishes().map((x) => [x.id, x.what]),
    [
      [1, 'pause'],
      [3, 'move'],
    ],
  );
  assert.equal(rows(dataDir, 'SELECT state FROM schedules WHERE id = 1')[0]?.state, 'active');
  assert.deepEqual(
    rows(dataDir, "SELECT * FROM relations WHERE relation = 'uses'"),
    [],
    'the person has not agreed yet, so the bot is not enabled early',
  );
});

it('actions right in the list; when the service or a run is done, the page updates by itself and keeps the filter', async () => {
  const list = (await web.open('schedules?state=active')).body;
  const row = (id: number) => new RegExp(`id="act-${id}".*?id="bot-|id="act-${id}".*`, 's').exec(list)?.[0] ?? '';
  assert.match(row(4), /value="4".*value="run".*value="pause".*value="back".*不能恢复.*value="delete"/s);
  assert.match(list, /do\/schedule-bot".*name="id" value="4".*part\/schedule-models\?id=4/s);
  assert.doesNotMatch(row(4), /value="move"/, 'already in the team group');
  assert.match(list, /value="first" disabled aria-current="true".*目前只有一个机器人/s);

  const watched = () => /data-poll="part\/(schedule-watch[^"]+)"/.exec(list2)?.[1]?.replaceAll('&amp;', '&') ?? '';
  let list2 = (await web.press('schedule-wish', { id: '4', what: 'pause' })).body;
  assert.match(text(list2), /即将暂停.*线上错误巡检.*正在暂停/);
  const url = watched();
  const same = await web.raw(`part/${url}`);
  assert.deepEqual([same.headers['x-done'], same.body], [undefined, ''], 'not done yet, so not switched');

  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  const store = new ScheduleStore(db);
  const old = store.get(4);
  try {
    store.set(4, { state: 'paused', byAdmin: true });
    store.granted(4, 'pause');
    assert.equal((await web.raw(`part/${url}`)).headers['x-done'], 'schedules?state=active');
    // A failed one keeps its reason and is not polled forever.
    store.wish(4, 'move', '管理员');
    store.hold(4, 'move', '机器人不在群里');
    list2 = (await web.open('schedules')).body;
    assert.match(text(list2), /线上错误巡检.*尚未转移：机器人不在群里/);
    // A running one is watched all along, and updates when it ends.
    store.granted(4, 'move');
    const main = { space: HALL, thread: '' };
    const now = Date.now();
    const run = store.begin({ scheduleId: 4, plannedAt: now, state: 'running', main, rev: 1, note: '' }) as number;
    list2 = (await web.open('schedules')).body;
    assert.match(text(list2), /线上错误巡检.*正在运行/);
    const going = watched();
    assert.equal((await web.raw(`part/${going}`)).headers['x-done'], undefined);
    store.setRun(run, { state: 'done', note: '新增 1 类错误', endedAt: now });
    assert.equal((await web.raw(`part/${going}`)).headers['x-done'], 'schedules');
    db.prepare('DELETE FROM schedule_runs WHERE id = ?').run(run);
  } finally {
    store.set(4, { state: old?.state ?? 'active', byAdmin: undefined });
    store.granted(4);
    db.close();
  }
  assert.doesNotMatch(await page('schedules/4'), /选择公共群后转移/);
});

it('INV-03: withdrawing permissions given to a task works at once and leaves a record; other permissions cannot be withdrawn here', async () => {
  const [edge] = rows(dataDir, "SELECT id FROM relations WHERE subject = 'job:1.1'");
  const [admin] = rows(dataDir, "SELECT id FROM relations WHERE subject = 'user:feishu:on_p0'");
  await web.open('schedules/1');
  assert.match(text((await web.press('schedule-revoke', { id: '1', edge: String(admin?.id) })).body), /已不存在/);
  await web.press('schedule-revoke', { id: '1', edge: String(edge?.id) });
  assert.equal(rows(dataDir, "SELECT id FROM relations WHERE subject = 'job:1.1'").length, 0);
  assert.equal(rows(dataDir, "SELECT id FROM relations WHERE subject = 'user:feishu:on_p0'").length, 1);
  assert.match(await page('changes'), /移除 定时任务「每日提交汇总」 对 github\/acme\/coupon 的写入权限/);
});

it('the team group can only be an enabled internal group without a tool of its own; one can also be created right there', async () => {
  const part = text(await web.part('schedule-hall'));
  assert.match(part, /订单组/);
  assert.doesNotMatch(part, /供应商联调/);
  assert.doesNotMatch(part, /销售组/);
  await web.open('schedules');
  const made = await web.press('schedule-hall-new', { name: '定时结果' });
  assert.match(text(made.body), /群组“定时结果”已创建，并选为团队公共群.*当前群组 定时结果/);
});

it('INV-15: running now only writes a request; there is no button for one paused by a person or waiting for approval, and submitting it directly has no effect either', async () => {
  const runnable = async (id: number) => /name="what" value="run"/.test((await web.open(`schedules/${id}`)).body);
  assert.deepEqual(
    [await runnable(4), await runnable(2), await runnable(3)],
    [true, false, true],
    'one that was paused automatically can',
  );
  await web.open('schedules/4');
  const done = await web.press('schedule-wish', { id: '4', what: 'run' });
  assert.match(text(done.body), /即将运行一次.*正在运行/);
  assert.match(text((await web.press('schedule-wish', { id: '2', what: 'run' })).body), /未运行：还在等管理员批准/);
  const asked = rows(dataDir, "SELECT schedule_id AS id FROM schedule_wishes WHERE what = 'run'").map((r) => r.id);
  assert.deepEqual(asked, [4]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec("UPDATE schedules SET body_json = json_remove(body_json, '$.auto') WHERE id = 3");
  assert.equal(await runnable(3), false);
  assert.match(text((await web.press('schedule-wish', { id: '3', what: 'run' })).body), /未运行：已由人暂停/);
  db.exec("UPDATE schedules SET body_json = json_set(body_json, '$.auto', json('true')) WHERE id = 3");
  db.close();
});

it("INV-19: changing the model really asks once with this bot's account and writes the request only if that passes; it can go back to following the bot", async () => {
  const asked = () =>
    rows(dataDir, "SELECT for_json AS f FROM schedule_wishes WHERE schedule_id = 4 AND what = 'model'").map((r) =>
      JSON.parse(String(r.f)),
    );
  await web.open('schedules/4');
  assert.match(text(await web.part('schedule-models?id=4')), /留空则与机器人一致.*思考强度.*验证并更换/);
  lab.mock.missing = 'model-gone';
  const bad = await web.press('schedule-model', { id: '4', other: 'model-gone' });
  lab.mock.missing = undefined;
  assert.match(text(bad.body), /模型未更换。接口地址或模型名称有误/);
  const lone = await web.press('schedule-model', { id: '4', effort: 'high' });
  assert.match(text(lone.body), /请同时选择模型/);
  assert.deepEqual(asked(), []);
  const n = lab.mock.requests.length;
  const good = await web.press('schedule-model', { id: '4', other: 'model-b', effort: 'high' });
  assert.match(text(good.body), /模型 model-b 验证通过/);
  assert.ok(lab.mock.requests.slice(n).every((r) => r.raw?.includes('"model":"model-b"')));
  assert.deepEqual([asked()[0]?.model.name, asked()[0]?.model.effort], ['model-b', 'high']);
  await web.press('schedule-model', { id: '4', other: '' });
  assert.deepEqual(asked(), [{}]);
});

it('with only one bot, says where to add another; changing to one that does not exist has no effect', async () => {
  assert.match(await page('schedules/4'), /目前只有一个机器人/);
  await web.open('schedules/3');
  assert.match(text((await web.press('schedule-bot', { id: '3', bot: 'cli_none' })).body), /该机器人不存在/);
  assert.match(text((await web.press('schedule-bot', { id: '3', bot: 'first' })).body), /即将更换为/);
  assert.deepEqual(
    rows(dataDir, "SELECT for_json AS f FROM schedule_wishes WHERE schedule_id = 3 AND what = 'bot'").map((r) =>
      JSON.parse(String(r.f)),
    ),
    [{}],
  );
});

it('batch actions show a result for each item, verify the same bot and model once, can retry and withdraw, move tasks from the old team group, and need confirmation to enable a group', async () => {
  await web.open('schedules');
  // Changing the model in a batch: 1 and 4 both belong to the first bot, so verification is sent once (one text and one
  // image check, not multiplied by the number of tasks).
  const before = lab.mock.requests.length;
  const res = await web.press('schedule-batch', { what: 'model', model: 'model-batch', pick: ['1', '4'] });
  assert.match(text(res.body), /批量更换模型已提交 2 个/);
  const calls = lab.mock.requests.slice(before).filter((r) => r.raw?.includes('"model":"model-batch"'));
  assert.equal(
    calls.length,
    2,
    'the same bot and model are verified once (one text and one image check), not once per task',
  );
  // Moving in a batch when task #3 needs the group enabled: skipped with a note unless allowEnable is checked, and
  // submitted when it is.
  const skipHost = await web.press('schedule-batch', { what: 'move', pick: ['3'] });
  assert.match(text(skipHost.body), /尚未在公共群启用.*请确认启用后重试/);
  const okHost = await web.press('schedule-batch', { what: 'move', pick: ['3'], allowEnable: '1' });
  assert.match(text(okHost.body), /批量转移到公共群已提交 1 个/);
  // A failed request on the details page can be retried or dismissed; a withdrawn (cancelling) request to change the
  // bot is not revived by changing the model.
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  const store = new ScheduleStore(db);
  store.wish(1, 'move', '管理员');
  store.hold(1, 'move', '群主尚未审批');
  await web.open('schedules/1');
  assert.match(await page('schedules/1'), /尚未转移.*群主尚未审批.*重试.*忽略/);
  await web.press('schedule-wish-op', { id: '1', what: 'move', op: 'retry' });
  assert.equal(store.wishes().find((x) => x.scheduleId === 1 && x.what === 'move')?.state, 'pending');
  await web.press('schedule-wish-op', { id: '1', what: 'move', op: 'cancel' });
  assert.equal(
    store.wishes().find((x) => x.scheduleId === 1 && x.what === 'move'),
    undefined,
  );
  store.wish(4, 'bot', '管理员', { bot: undefined });
  store.hold(4, 'bot', '等待私聊', true);
  store.cancel(4, 'bot');
  await web.open('schedules/4');
  await web.press('schedule-model', { id: '4', other: '' });
  assert.equal(store.wishes().find((x) => x.scheduleId === 4 && x.what === 'bot')?.state, 'cancelling');
  store.granted(4, 'bot');
  // After the team group changed (to “定时结果” in an earlier test), task #4, still in the old team group HALL, is listed
  // and can be moved with one click.
  assert.match(await page('schedules'), /仍在旧公共群运行.*线上错误巡检.*全部迁移到当前公共群/);
  // Pausing in a batch: enabled ones are submitted, paused ones are skipped with the reason; filtering by bot works.
  const paused = await web.press('schedule-batch', { what: 'pause', pick: ['1', '3'] });
  assert.match(text(paused.body), /批量暂停已提交 1 个，其余 1 个原因见下方/);
  assert.match(text(paused.body), /当前不是启用或等待批准状态/);
  assert.match(await page('schedules?bot=first'), /每日提交汇总/);
  assert.doesNotMatch(await page('schedules?bot=first'), /退款对账/);
  db.close();
});
