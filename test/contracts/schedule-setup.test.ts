// D-107: in the admin console, an admin runs a scheduled task once, or changes its bot or model. Content and identity
// stay the same, and only the service does the work; the session layer and permission tables are real.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import type { ThreadRef } from '../../src/contracts/index.ts';
import { type Schedule, ScheduleStore, scheduleBot, scheduleDest } from '../../src/session/index.ts';
import { drivers, feishuDriver, REPO, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { APP_ID } from '../support/mock-feishu.ts';

after(removeDirs);

const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '助手' };
const TEAM = 'oc_team';
const spec = {
  ...{ version: 1, rev: 1, title: '每日汇总', what: '汇总', quiet: false, writes: [] },
  when: { cron: '0 9 * * *', zone: 'Asia/Shanghai' },
};
type Kit = Awaited<ReturnType<typeof kit>>;
type Make = Parameters<typeof setup>[0];

async function kit(make: Make, home: ThreadRef, o: Partial<Schedule> = {}, how: Parameters<typeof setup>[1] = {}) {
  const t = await setup(make, how);
  const channel = t.d.adapter.name;
  const store = new ScheduleStore(t.db);
  const owner = { channel, id: channel === 'feishu' ? 'on_pm' : 'pm-bob', name: 'pm-bob' };
  await t.d.say('chat', 'pm-bob', '大家好', false);
  const base = { state: 'active' as const, owner, home, spec, fails: 0, createdAt: Date.now() };
  store.add({ ...base, nextAt: Date.now() + 1e9, ...o });
  await t.sessions.recover();
  const settled = async (what: 'run' | 'bot' | 'model' | 'move' | 'pause') => {
    const mine = () => store.wishes().find((w) => w.what === what);
    await until(`${what} has a result`, () => !mine() || !!mine()?.trouble);
    const why = mine()?.trouble ?? '';
    await t.sessions.idle();
    return why;
  };
  return { ...t, store, owner, settled, only: () => store.get(1) as Schedule };
}
async function scene(t: Promise<Kit>, f: (t: Kit) => Promise<void>) {
  const k = await t;
  try {
    await f(k);
  } finally {
    k.sessions.stop();
    await k.sessions.idle();
    k.d.close();
  }
}

for (const [name, make] of drivers) {
  const home = { space: name === '飞书' ? TEAM : 'main', thread: '' };
  describe(`D-107, running now and changing the model in the console: ${name}`, { concurrency: true }, () => {
    it("INV-15: runs the content they confirmed under their identity; the schedule stays, and they are told privately; this turn uses the chosen model, and later messages use the bot's", () =>
      scene(kit(make, home), async (t) => {
        const { store, executor, only, d } = t;
        const next = only().nextAt;
        store.wish(1, 'model', '管理员', { model: { name: 'model-b', effort: 'high' } });
        assert.equal(await t.settled('model'), '');
        assert.match(d.dm('pm-bob'), /已更换模型[\s\S]*model-b/);
        store.wish(1, 'run', '管理员');
        await until('the run is over', () => store.runs(1)[0]?.state === 'done');
        await t.sessions.idle();
        assert.equal(only().nextAt, next);
        assert.match(d.dm('pm-bob'), /即将运行一次[\s\S]*在管理后台触发/);
        const [run] = executor.turns;
        assert.deepEqual([run?.commander.id, run?.model], [t.owner.id, { name: 'model-b', effort: 'high' }]);
        assert.match(run?.prompt ?? '', /汇总$/);
        await d.say('task1', 'pm-bob', '再说细一点', true);
        await until('carries on answering', () => executor.turns.length === 2);
        await t.sessions.idle();
        assert.equal(executor.turns[1]?.model, undefined);
        store.wish(1, 'model', '管理员');
        await t.settled('model');
        assert.equal(only().model, undefined);
      }));

    it('INV-15: one paused by a person is neither run nor resumed for them; one paused by the service can be tried once and stays paused', () =>
      scene(kit(make, home, { state: 'paused', nextAt: undefined, why: '由 pm-bob 暂停。' }), async (t) => {
        const { store, only, executor } = t;
        store.wish(1, 'run', '管理员');
        assert.match(await t.settled('run'), /已由人暂停，恢复后才能运行/);
        assert.equal(executor.turns.length, 0);
        store.set(1, { auto: true });
        store.wish(1, 'run', '管理员');
        assert.equal(await t.settled('run'), '');
        await until('the run is over', () => store.runs(1)[0]?.state === 'done');
        assert.equal(only().state, 'paused');
      }));

    it("INV-12: running now is no way around an admin's pending approval of write access", () =>
      scene(kit(make, home, { state: 'asking', nextAt: undefined, asked: [REPO] }), async (t) => {
        t.store.wish(1, 'run', '管理员');
        assert.match(await t.settled('run'), /还在等管理员批准/);
        assert.equal(t.executor.turns.length, 0);
      }));
  });
}

describe('D-107, D-88: changing the bot', { concurrency: true }, () => {
  const both = { helper: HELPER.id };
  const feishu = () => feishuDriver({ helper: HELPER });
  const mockOf = (t: Kit) => (t.d as Awaited<ReturnType<typeof feishuDriver>>).mock;
  const enabled = (t: Kit) => t.db.prepare(`SELECT 1 FROM relations WHERE relation = 'uses'`).all().length > 0;

  it('INV-04: a bot outside the group is added first, and enabled and switched to only after joining; then it runs the task in the original group, and the separately chosen model is dropped', () =>
    scene(kit(feishu, { space: TEAM, thread: '' }, { model: { name: 'model-b' } }, both), async (t) => {
      const { store, only } = t;
      const mock = mockOf(t);
      mock.botsIn.set(TEAM, [APP_ID]);
      mock.quirks.approvals.add(TEAM);
      store.wish(1, 'bot', '管理员', { bot: HELPER.id });
      assert.match(await t.settled('bot'), /无法将机器人加入安排它的群组/);
      assert.deepEqual([scheduleBot(only()), enabled(t)], [undefined, false]);
      mock.quirks.approvals.clear();
      store.wish(1, 'bot', '管理员', { bot: HELPER.id });
      assert.equal(await t.settled('bot'), '');
      assert.deepEqual(mock.botsIn.get(TEAM), [APP_ID, HELPER.id]);
      assert.deepEqual([scheduleBot(only()), only().model, enabled(t)], [HELPER.id, undefined, true]);
      assert.match(t.d.dm('pm-bob'), /已更换机器人[\s\S]*以后由「助手」运行[\s\S]*model-b.*跟随新机器人/);
      store.wish(1, 'run', '管理员');
      await until('the run is over', () => store.runs(1)[0]?.state === 'done');
      await t.sessions.idle();
      assert.deepEqual(store.runs(1)[0]?.main, { space: TEAM, thread: '', bot: HELPER.id });
      const said = mock.main(TEAM).filter((m) => m.sender.sender_type === 'app');
      assert.deepEqual([...new Set(said.map((m) => m.sender.id))], [HELPER.id]);
    }));

  it('INV-19: set up in a private chat: someone who never spoke to the new bot is notified, and the change completes by itself once they send it a message', () => {
    const home = { space: 'p2p_ou_pm', thread: '', private: true } as const;
    return scene(kit(feishu, home, {}, both), async (t) => {
      const { store, only } = t;
      const mock = mockOf(t);
      store.wish(1, 'bot', '管理员', { bot: HELPER.id });
      assert.match(await t.settled('bot'), /等待 pm-bob 给「助手」发一条消息后自动完成/);
      assert.equal(store.wishes()[0]?.state, 'waiting');
      assert.equal(scheduleBot(only()), undefined);
      assert.match(t.d.dm('pm-bob'), /请给「助手」发一条消息/);
      t.grants.useBot(`feishu:${TEAM}`, HELPER.id, true);
      mock.say({ chat: TEAM, user: 'ou_pm', text: '你好', mention: false, private: true, bots: [HELPER.id] });
      await until('answered', () => t.executor.turns.length === 1);
      // No second click by an admin: the service completes the change at its next check.
      await until('the change completes by itself', () => scheduleBot(only()) === HELPER.id);
      await t.sessions.idle();
      assert.deepEqual(scheduleDest(only()), { space: 'p2p1_ou_pm', thread: '', private: true, bot: HELPER.id });
      store.wish(1, 'run', '管理员');
      await until('the run is over', () => store.runs(1)[0]?.state === 'done');
      assert.equal(store.runs(1)[0]?.main.space, 'p2p1_ou_pm');
      // A private chat task already moved to the team group needs no private chat to change bots; allowEnable=false
      // never enables one silently; a new model can come along; each action in a row has its own card number.
      const HALL = 'oc_hall';
      mock.members.set(HALL, [['ou_pm', 'pm-bob']]);
      mock.botsIn.set(HALL, [APP_ID]);
      t.grants.open(`feishu:${HALL}`);
      store.set(1, { movedTo: HALL, runBot: null, dm: undefined });
      store.wish(1, 'bot', '管理员', { bot: HELPER.id, allowEnable: false });
      assert.match(await t.settled('bot'), /尚未在公共群中启用/);
      store.wish(1, 'bot', '管理员', { bot: HELPER.id, allowEnable: true, model: { name: 'model-c' } });
      assert.equal(await t.settled('bot'), '');
      assert.deepEqual([scheduleBot(only()), only().model?.name], [HELPER.id, 'model-c']);
      store.wish(1, 'pause', '管理员');
      assert.equal(await t.settled('pause'), '');
      const ids = t.db
        .prepare('SELECT card FROM private_cards ORDER BY sent_at')
        .all()
        .map((r) => String(r.card));
      assert.ok(ids.some((id) => id.startsWith('sched:1:bot:')));
      assert.ok(ids.some((id) => id.startsWith('sched:1:pause:')));
      assert.ok(ids.every((id) => !id.startsWith('note:')));
    });
  });

  it("INV-12: from direct to sandbox mode, missing write access still needs an admin's approval, and nothing runs before that; going back to direct mode needs no wait", () => {
    const home = { space: TEAM, thread: '', bot: HELPER.id };
    const writes = { spec: { ...spec, writes: [REPO] } };
    return scene(kit(feishu, home, writes, { ...both, direct: HELPER.id }), async (t) => {
      const { store, only, grants } = t;
      grants.grant('feishu:oc_team', 'read', `${REPO.system}/${REPO.name}`);
      grants.setUser('feishu:on_pm', true);
      store.wish(1, 'bot', '管理员');
      assert.equal(await t.settled('bot'), '');
      assert.deepEqual([scheduleBot(only()), only().state, only().asked], [undefined, 'asking', [REPO]]);
      store.wish(1, 'bot', '管理员', { bot: HELPER.id });
      assert.equal(await t.settled('bot'), '');
      assert.deepEqual([scheduleBot(only()), only().state, only().asked], [HELPER.id, 'active', undefined]);
    });
  });

  it('INV-04: cannot change to a direct-mode bot that the person who set it up is not authorized to use', () =>
    scene(kit(feishu, { space: TEAM, thread: '' }, {}, { ...both, direct: HELPER.id }), async (t) => {
      t.store.wish(1, 'bot', '管理员', { bot: HELPER.id });
      assert.match(await t.settled('bot'), /安排它的群组现在不能使用/);
      assert.equal(t.only().home.bot, undefined);
    }));
});

describe('D-107, requests from the admin console', { concurrency: true }, () => {
  it("after upgrading an old table, unfinished requests are still there; another kind of request does not replace a move waiting for the person's consent, but deleting does", () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE schedule_wishes (schedule_id INTEGER PRIMARY KEY, what TEXT NOT NULL, by TEXT NOT NULL,
      at INTEGER NOT NULL, trouble TEXT, asked INTEGER NOT NULL DEFAULT 0);
      INSERT INTO schedule_wishes VALUES (1, 'move', '管理员', 5, '等待 pm-bob 同意', 1)`);
    const store = new ScheduleStore(db);
    const kinds = () => store.wishes().map((w) => [w.what, w.asked]);
    assert.deepEqual(kinds(), [['move', true]]);
    store.wish(1, 'run', '管理员');
    store.wish(1, 'run', '管理员');
    assert.deepEqual(kinds(), [
      ['move', true],
      ['run', false],
    ]);
    store.wish(1, 'back', '管理员');
    assert.deepEqual(
      kinds().map(([k]) => k),
      ['run', 'back'],
    );
    store.wish(1, 'delete', '管理员');
    assert.deepEqual(
      new ScheduleStore(db).wishes().map((w) => w.what),
      ['delete'],
    );
  });
});
