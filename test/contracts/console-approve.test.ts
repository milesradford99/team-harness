// D-112: handling something in the admin console is the same as handling it in the chat. The admin console, session
// layer and permission tables are real; the executor is fake.
// The service picks up clicks written by the console (local-clicks.ts). That the brain process really does so is in the
// scenario approval.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { cliUser, followLocalClicks, LocalClicks, metBy, startPulse, startWeb } from '../../src/brain/index.ts';
import { Secrets } from '../../src/config/index.ts';
import { AccessChanges, AccessHistory, Grants } from '../../src/policy/index.ts';
import { type Schedule, ScheduleStore } from '../../src/session/index.ts';
import { configure } from '../support/brain.ts';
import { APPROVER, drivers, feishuDriver, REPO, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { text } from '../support/web-client.ts';

const dirs: string[] = [];
after(() => {
  removeDirs();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const ME = `${userInfo().username}（本机）`;
const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '助手' };
const spec = {
  ...{ version: 1, rev: 1, title: '每日汇总', what: '汇总', quiet: false, writes: [REPO] },
  when: { cron: '0 9 * * *', zone: 'Asia/Shanghai' },
};

async function kit(make: Parameters<typeof setup>[0], how: Parameters<typeof setup>[1] = {}) {
  const t = await setup(make, how);
  const dataDir = mkdtempSync(join(tmpdir(), 'th-approve-'));
  dirs.push(dataDir);
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9' });
  t.db.exec(`CREATE TABLE setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')`);
  const runner = { start: () => [], stop: () => false, installed: () => true };
  const web = await startWeb({ dataDir, db: t.db, secrets: new Secrets(dataDir) }, { runner, catalog: [] });
  const stops: (() => void)[] = [];
  /** Starts the service, which handles clicks from the console. */
  const run = () =>
    stops.push(
      startPulse(t.db, () => true),
      followLocalClicks(t.db, t.sessions.local, (m) => console.error(m)),
    );
  const open = async (path = '') => (await fetch(new URL(path, web.url))).text();
  const page = async (path = '') => text(await open(path));
  /** Clicks once on the overview and returns the page it leads back to. */
  const press = async (card: string, button: string) => {
    const r = await fetch(new URL('do/decide', web.url), {
      method: 'POST',
      headers: { origin: new URL(web.url).origin, referer: web.url },
      body: new URLSearchParams({ card, button }),
    });
    return text(await r.text());
  };
  const channel = t.d.adapter.name;
  const store = new ScheduleStore(t.db);
  const owner = { channel, id: channel === 'feishu' ? 'on_pm' : 'pm-bob', name: 'pm-bob' };
  const home = { space: channel === 'feishu' ? 'oc_team' : 'main', thread: '' };
  const schedule = (o: Partial<Schedule>) =>
    store.add({ ...{ state: 'active', owner, home, spec, fails: 0, createdAt: Date.now() }, ...o }).id;
  /** A task of pm-bob wants to write to a repository and opened a request. */
  const ask = async () => {
    const n = t.executor.turns.length;
    await t.d.say('chat', 'pm-bob', '改一下分页 sleep=300', true);
    await until('starts working', () => t.executor.turns.length > n);
    t.wantsWrite(n);
    const id = new AccessHistory(t.db).waiting().at(-1)?.id as string;
    await until('an admin gets the card', () => t.d.dm(APPROVER).includes('申请写入'));
    await t.sessions.idle();
    return id;
  };
  const close = async () => {
    for (const stop of stops) stop();
    t.sessions.stop();
    await t.sessions.idle();
    await web.close();
    t.d.close();
  };
  return { ...t, run, open, page, press, store, schedule, owner, ask, close, clicks: new LocalClicks(t.db) };
}
type Kit = Awaited<ReturnType<typeof kit>>;
async function scene(t: Promise<Kit>, f: (t: Kit) => Promise<void>) {
  const k = await t;
  try {
    await f(k);
  } finally {
    await k.close();
  }
}

for (const [name, make] of drivers) {
  describe(`D-112, handling in the admin console: ${name}`, { concurrency: true }, () => {
    it('INV-05, INV-08: approving once lets the waiting task carry on, and the card in the chat shows the result and that it was handled on this machine; clicking in the chat afterwards says it was already handled', () =>
      scene(kit(make), async (t) => {
        t.run();
        const id = await t.ask();
        assert.match(await t.page(), /pm-bob 申请写入 order-service .*改一下分页.*批准本次.*拒绝.*长期批准/);
        assert.match(await t.page('approvals'), /批准本次/, 'it can be handled right on the approvals page too');
        assert.match(await t.press(id, 'once'), /已批准，仅本次有效/);
        await until('carries on', () => t.executor.turns.length === 2);
        await t.sessions.idle();
        assert.ok(t.d.dm(APPROVER).includes(`处理人：${ME}`), t.d.dm(APPROVER));
        const [done] = new AccessHistory(t.db).tickets();
        assert.deepEqual([done?.choice, done?.decidedBy?.channel], ['once', 'cli']);
        assert.match(await t.page('approvals?show=all'), /已批准，仅本次 .*（本机）/);
        assert.doesNotMatch(await t.page('people'), new RegExp(ME), 'whoever works on the machine is not a member');
        const by = {
          channel: t.owner.channel,
          id: t.owner.channel === 'feishu' ? 'on_carol' : APPROVER,
          name: APPROVER,
        };
        const late = t.sessions.handlers.click({
          id: 'late',
          thread: { space: 'x', thread: '' },
          card: id,
          button: 'reject',
          by,
        });
        assert.match(late.text, /该申请已处理/);
      }));

    it('rejecting; after a click in the chat, the console says it was already handled; cards and buttons not in the list are refused', () =>
      scene(kit(make), async (t) => {
        t.run();
        const id = await t.ask();
        for (const [card, button] of [
          ['change:1-1', 'undo'],
          [id, 'have'],
          [id, 'role:所有人'],
        ] as const)
          assert.match(await t.press(card, button), /该事项已处理，或内容已更改/);
        assert.equal(t.clicks.waiting().length, 0);
        assert.match(await t.press(id, 'reject'), /已拒绝/);
        assert.equal(t.executor.turns.length, 1);
        const other = await t.ask();
        await t.d.click({ dm: APPROVER }, APPROVER, 'once');
        assert.match(await t.press(other, 'reject'), /该事项已处理/);
        // The page was not refreshed yet and both clicked at once: the service decides, and only the first counts.
        const n = t.clicks.put(other, 'reject', cliUser());
        await until('has a result', () => !!t.clicks.get(n)?.done);
        assert.match(t.clicks.get(n)?.done?.text ?? '', /该申请已处理/);
      }));

    it('a click while the service is not running says it was submitted, and a change of mind counts; it is handled after the start', () =>
      scene(kit(make), async (t) => {
        const id = await t.ask();
        assert.match(await t.press(id, 'reject'), /已提交“拒绝”，服务启动后处理/);
        assert.match(await t.press(id, 'once'), /已提交“批准本次”，服务启动后处理/);
        assert.equal(t.executor.turns.length, 1);
        t.run();
        await until('caught up', () => t.executor.turns.length === 2);
      }));

    it('permanent access given elsewhere happens to satisfy the waiting request: the task carries on, credited to whoever gave the access', () =>
      scene(kit(make), async (t) => {
        const id = await t.ask();
        const met = () => new AccessChanges(t.db).met();
        assert.deepEqual(met(), []);
        const who = `${t.owner.channel}:${t.owner.id}`;
        new Grants(t.db, cliUser()).grant(who, 'write', `${REPO.system}/${REPO.name}`);
        assert.deepEqual(met(), [id]);
        met().forEach(metBy(t.sessions.local));
        await until('carries on', () => t.executor.turns.length === 2);
        await t.sessions.idle();
        assert.ok(t.d.dm(APPROVER).includes(`pm-bob 已有长期权限。处理人：${ME}`), t.d.dm(APPROVER));
        assert.match(await t.page('approvals?show=all'), /已有长期权限，自动批准/);
      }));

    it("approving or rejecting a scheduled task's write access: the person who set it up gets a private message, and only this task gets the access", () =>
      scene(kit(make), async (t) => {
        t.run();
        const asking = { state: 'asking' as const, asked: [REPO] };
        const [yes, no] = [t.schedule(asking), t.schedule(asking)];
        assert.match(await t.page(), /定时任务「每日汇总」申请写入权限.*申请写入：forge\/acme\/order-service.*批准/);
        assert.match(await t.press(`job:${yes}.1`, 'yes'), /已批准/);
        assert.equal(t.store.get(yes)?.state, 'active');
        await t.sessions.idle();
        assert.match(t.d.dm('pm-bob'), /已批准写入/);
        const edges = t.db.prepare(`SELECT subject, by FROM relations WHERE subject LIKE 'job:%'`).all();
        assert.deepEqual(
          edges.map((e) => ({ ...e })),
          [{ subject: `job:${yes}.1`, by: cliUser() }],
        );
        assert.match(await t.press(`job:${no}.1`, 'reject'), /已拒绝/);
        assert.equal(t.store.get(no)?.state, 'paused');
        assert.ok(
          !(await t.open()).includes(`value="schedule:${no}"`),
          'no more nudging to resume it after a rejection',
        );
        const detail = await t.page(`schedules/${no}`);
        assert.match(detail, /「每日汇总」已暂停.*恢复/);
        assert.doesNotMatch(detail, /已自动暂停/, 'an admin did not approve it; nothing went wrong');
        await t.sessions.idle();
        assert.match(t.d.dm('pm-bob'), /未批准写入/);
      }));

    it('INV-15: resuming a task that was paused automatically or by an admin tells the person who set it up; one they paused themselves has no button and cannot be resumed', () =>
      scene(kit(make), async (t) => {
        t.run();
        const ready = { ...spec, writes: [] };
        const paused = { state: 'paused' as const, spec: ready };
        const auto = t.schedule({ ...paused, auto: true, why: '连续 3 次运行失败。' });
        const own = t.schedule({ ...paused, why: '由 pm-bob 暂停。' });
        const admin = t.schedule({ spec: ready, nextAt: Date.now() + 1e9 });
        await t.sessions.recover();
        t.store.wish(admin, 'pause', '管理员');
        await until('paused', () => t.store.get(admin)?.state === 'paused');
        const home = await t.open();
        assert.match(text(home), /已自动暂停 .*连续 3 次运行失败.*恢复/);
        const offers = (body: string, id: number) => body.includes(`value="schedule:${id}"`);
        assert.deepEqual(
          [auto, own, admin].map((id) => offers(home, id)),
          [true, false, false],
          'no nudging for one they stopped themselves',
        );
        assert.ok(offers(await t.open(`schedules/${admin}`), admin), 'resumed on its own page');
        assert.ok(!offers(await t.open(`schedules/${own}`), own));
        for (const id of [auto, admin]) {
          assert.match(await t.press(`schedule:${id}`, 'resume'), /已启用/);
          assert.equal(t.store.get(id)?.state, 'active');
        }
        assert.match(await t.press(`schedule:${own}`, 'resume'), /该事项已处理/);
        const n = t.clicks.put(`schedule:${own}`, 'resume', cliUser());
        await until('has a result', () => !!t.clicks.get(n)?.done);
        assert.match(t.clicks.get(n)?.done?.text ?? '', /由 pm-bob 本人暂停，仅本人可以恢复/);
        assert.equal(t.store.get(own)?.state, 'paused');
        await t.sessions.idle();
        assert.ok(t.d.dm('pm-bob').includes(`由 ${ME} 在管理后台恢复`), t.d.dm('pm-bob'));
      }));

    it('INV-15: only the person who set it up can decide its content and where it moves, and a click through here does not count; no channel is called cli, so nobody can pretend to be it in a chat (INV-12)', () =>
      scene(kit(make), async (t) => {
        const id = t.schedule({ state: 'draft', draft: { ...spec, at: Date.now() } });
        t.store.wish(id, 'move', '管理员');
        t.store.hold(id, 'move', '等待 pm-bob 同意', true);
        const cli = { channel: 'cli', id: 'root', name: 'root（本机）' };
        const press = (card: string, button: string) => t.sessions.local({ card, button, by: cli }).text;
        assert.match(press(`plan:${id}.1`, 'ok'), /仅 pm-bob 可以确认/);
        assert.match(press(`move:${id}`, 'yes'), /仅 pm-bob 可以决定/);
        assert.equal(t.store.get(id)?.state, 'draft');
        assert.notEqual(t.d.adapter.name, 'cli');
      }));
  });
}

it('authorizing a member for a direct-mode bot: one click on the overview and the waiting task carries on', () =>
  scene(
    kit(() => feishuDriver({ helper: HELPER }), { helper: HELPER.id, direct: HELPER.id }),
    async (t) => {
      t.run();
      const { mock } = t.d as Awaited<ReturnType<typeof feishuDriver>>;
      mock.say({ chat: 'oc_team', user: 'ou_pm', text: '看下日志', mention: true, bots: [HELPER.id] });
      const held = () => t.db.prepare(`SELECT 1 FROM turns WHERE status = 'held'`).get();
      await until('waiting to be authorized', () => !!held() && t.d.dm(APPROVER).includes('申请使用机器人'));
      const home = await t.page();
      assert.match(home, /pm-bob 申请使用机器人 .*1 个任务等待执行.*授权使用/);
      assert.doesNotMatch(home, /申请启用/, 'it is not waiting for the group to be enabled');
      const after = await t.press('use:feishu:on_pm', 'allow');
      assert.match(after, /已授权/);
      assert.doesNotMatch(after, /申请使用机器人/, 'back on the overview after the click, the row is gone');
      await until('carries on', () => t.executor.turns.length === 1);
    },
  ));
