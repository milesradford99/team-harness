// D-101, INV-04: moving a scheduled task to the team group: who can be added, and when the bot is enabled.
// Several bots and failures to add people exist only in Feishu, so this runs against the mock Feishu; the session layer
// and permission tables are real.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { ThreadRef } from '../../src/contracts/index.ts';
import { ScheduleStore } from '../../src/session/index.ts';
import { drivers, feishuDriver, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { APP_ID } from '../support/mock-feishu.ts';

after(removeDirs);

const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '助手' };
const [TEAM, HALL] = ['oc_team', 'oc_hall'];
const spec = {
  ...{ version: 1, rev: 1, title: '每日汇总', what: '汇总', quiet: false, writes: [] },
  when: { cron: '0 9 * * *', zone: 'Asia/Shanghai' },
};

/** One that is already set up; the team group has only the admin and the bots in inHall. */
async function scene(o: { home: ThreadRef; inHall: string[] }, f: (t: Awaited<ReturnType<typeof kit>>) => unknown) {
  const t = await kit(o);
  try {
    await f(t);
  } finally {
    t.sessions.stop();
    await t.sessions.idle();
    t.d.close();
  }
}
async function kit({ home, inHall }: { home: ThreadRef; inHall: string[] }) {
  const d = await feishuDriver({ helper: HELPER });
  const t = await setup(() => d, { helper: HELPER.id });
  const { mock } = d;
  mock.members.set(HALL, [['ou_carol', 'ops-carol']]);
  mock.botsIn.set(HALL, inHall);
  t.grants.open(`feishu:${HALL}`);
  const store = new ScheduleStore(t.db);
  const owner = { channel: 'feishu', id: 'on_pm', name: 'pm-bob' };
  store.add({ state: 'active', owner, home, spec, fails: 0, createdAt: Date.now(), nextAt: Date.now() + 1e9 });
  store.setHall(HALL);
  await t.sessions.recover();
  return {
    ...{ ...t, d, mock, store },
    enabled: () => t.db.prepare(`SELECT 1 FROM relations WHERE relation = 'uses'`).all().length > 0,
    trouble: () => store.wishes()[0]?.trouble ?? '',
    moved: () => store.get(1)?.movedTo === HALL,
    move: async () => {
      store.wish(1, 'move', '管理员');
      await until('has a result', () => store.get(1)?.movedTo === HALL || !!store.wishes()[0]?.trouble);
      await t.sessions.idle();
    },
  };
}
const byHelper: ThreadRef = { space: TEAM, thread: '', bot: HELPER.id };
const byFirst: ThreadRef = { space: TEAM, thread: '' };

describe('D-101, D-88: moving to the team group with several bots', { concurrency: true }, () => {
  it('the bot that set it up is not in the team group: a bot inside adds it, it is enabled only after joining, and it runs the task there from then on', () =>
    scene({ home: byHelper, inHall: [APP_ID] }, async (t) => {
      t.grants.useBot(`feishu:${TEAM}`, HELPER.id, true);
      await t.move();
      assert.equal(t.trouble(), '');
      assert.deepEqual(t.mock.botsIn.get(HALL), [APP_ID, HELPER.id]);
      assert.ok(t.mock.members.get(HALL)?.some(([id]) => id === 'ou_pm'));
      t.store.set(1, { nextAt: Date.now() - 1000 });
      await until('ran in the team group', () => t.store.runs(1)[0]?.state === 'done');
      await t.sessions.idle();
      assert.deepEqual(t.store.runs(1)[0]?.main, { space: HALL, thread: '', bot: HELPER.id });
      const lines = t.mock.main(HALL).map((m) => m.sender.id);
      assert.deepEqual([...new Set(lines)], [HELPER.id]);
      // It was on HELPER, goes back to the first bot (runBot=null) and is moved again: the notice in the original group
      // must come from the first bot, not the old home.bot.
      t.store.set(1, { movedTo: undefined, runBot: null });
      const beforeTeam = t.mock.main(TEAM).length;
      await t.move();
      assert.equal(t.mock.main(TEAM).slice(beforeTeam).at(-1)?.sender.id, APP_ID);
    }));

  it('when the team group has only other bots, they add the first bot too', () =>
    scene({ home: byFirst, inHall: [HELPER.id] }, async (t) => {
      await t.move();
      assert.equal(t.trouble(), '');
      assert.ok(t.moved());
      assert.deepEqual(t.mock.botsIn.get(HALL), [HELPER.id, APP_ID]);
      // After the requester leaves the team group, failure notices go to the private chat, and the automatic
      // pause after repeated failures does not @ them again.
      t.mock.members.set(HALL, [['ou_carol', 'ops-carol']]);
      t.executor.play = async () => {
        throw new Error('upstream error');
      };
      t.store.set(1, { nextAt: Date.now() - 1000 });
      await until('the first failure', () => t.store.runs(1)[0]?.state === 'failed');
      await t.sessions.idle();
      assert.match(t.d.dm('pm-bob'), /定时任务「每日汇总」需要你处理/);
      t.store.set(1, { fails: 2, nextAt: Date.now() - 1000 });
      t.executor.play = async () => {
        throw new Error('a third, different error');
      };
      await until('paused automatically', () => t.store.get(1)?.state === 'paused');
      await t.sessions.idle();
      assert.match(t.d.dm('pm-bob'), /连续 3 次运行失败/);
      // After the move, list_schedules in the team group shows it and can act on it, and the original group only
      // shows that it moved.
      t.mock.members.set(HALL, [
        ['ou_carol', 'ops-carol'],
        ['ou_pm', 'pm-bob'],
      ]);
      t.store.set(1, { state: 'active', fails: 0, why: undefined, auto: undefined, nextAt: Date.now() + 1e9 });
      let inHall = '';
      let inTeam = '';
      let blocked = '';
      let where: 'hall' | 'team' = 'hall';
      t.executor.play = async (r) => {
        const list = r.tools?.find((x) => x.name === 'list_schedules');
        const change = r.tools?.find((x) => x.name === 'change_schedule');
        if (where === 'hall') inHall = String(await list?.call({}));
        else {
          inTeam = String(await list?.call({}));
          try {
            await change?.call({ id: 1, action: 'pause' });
          } catch (e) {
            blocked = (e as Error).message;
          }
        }
        return '好';
      };
      t.mock.say({ chat: HALL, user: 'ou_pm', text: '查定时任务', mention: true });
      await until('found in the team group', () => inHall.includes('每日汇总'));
      assert.doesNotMatch(inHall, /moved to the team group/);
      where = 'team';
      t.mock.say({ chat: TEAM, user: 'ou_pm', text: '查定时任务', mention: true });
      await until('the original group sees that it moved', () => inTeam.includes('moved to the team group'));
      await t.sessions.idle();
      assert.match(blocked, /moved to the team group/);
      // Falling back when the team group is unavailable records fallback=true.
      t.store.set(1, { nextAt: Date.now() - 1000 });
      t.db.exec(`DELETE FROM relations WHERE relation = 'reader' AND subject LIKE '%${HALL}'`);
      t.executor.play = async () => '回退成功';
      await until('the fallback run is over', () => t.store.runs(1)[0]?.state === 'done');
      assert.equal(t.store.runs(1)[0]?.fallback, true);
      assert.equal(t.store.runs(1)[0]?.main.space, TEAM);
    }));

  it('INV-04: the bot is never enabled early when it was not added, the person did not agree or the team group is not enabled', async () => {
    await scene({ home: byHelper, inHall: [APP_ID] }, async (t) => {
      t.mock.quirks.approvals.add(HALL);
      await t.move();
      assert.match(t.trouble(), /进群审批.*群主或管理员同意后重试$/);
      assert.deepEqual([t.moved(), t.enabled()], [false, false]);
      t.mock.quirks.approvals.clear();
      t.db.exec(`DELETE FROM relations WHERE relation = 'reader' AND subject LIKE '%${HALL}'`);
      await t.move();
      assert.match(t.trouble(), /公共群现在不能使用/);
      assert.deepEqual([t.moved(), t.enabled()], [false, false]);
      t.grants.open(`feishu:${HALL}`);
      await t.move();
      assert.deepEqual([t.moved(), t.enabled()], [true, true]);
    });
    const home = { space: 'p2p1_ou_pm', thread: '', private: true, bot: HELPER.id } as const;
    await scene({ home, inHall: [APP_ID] }, async (t) => {
      await t.move();
      assert.match(t.trouble(), /等待 pm-bob 同意/);
      assert.deepEqual([t.moved(), t.enabled()], [false, false]);
      // An admin withdraws a pending request to move a private chat task: the card says it was withdrawn, and the
      // request is cleared.
      t.store.cancel(1, 'move');
      await until('withdrawn', () => t.store.wishes().length === 0);
      await t.sessions.idle();
      assert.match(t.d.dm('pm-bob'), /已撤回/);
      // Moved again and agreed: the agreement and the move stay on the same private card from the first bot, with no
      // duplicate card from the helper.
      await t.move();
      assert.equal(await t.d.click({ dm: 'pm-bob' }, 'pm-bob', 'yes'), '已同意');
      await until('moved', t.moved);
      await t.sessions.idle();
      assert.equal(t.enabled(), true);
      assert.equal(t.mock.messages.filter((m) => m.chat_id === 'p2p1_ou_pm').length, 0);
      assert.match(t.d.dm('pm-bob'), /定时任务「每日汇总」已转移/);
      // Replying to the first bot, which sent the notice: list_schedules finds this task even though it runs on the
      // helper.
      let listed = '';
      t.executor.play = async (r) => {
        listed = String(await r.tools?.find((x) => x.name === 'list_schedules')?.call({}));
        return '好';
      };
      t.mock.say({ chat: TEAM, user: 'ou_pm', text: '有哪些定时任务', mention: false, private: true });
      await until('found', () => listed.includes('每日汇总'));
      assert.match(listed, /每日汇总.*run by "助手"/);
    });
  });

  it('the app lacks the permission to add people: says which one is missing and what to do', () =>
    scene({ home: byFirst, inHall: [APP_ID] }, async (t) => {
      t.mock.quirks.cannotInvite.add(APP_ID);
      await t.move();
      assert.match(t.trouble(), /缺少权限 im:chat\.members:write_only.*手动添加$/);
    }));

  it('the thread was created but no ID came back: keeps replying to that message instead of sending it again', () =>
    scene({ home: byFirst, inHall: [APP_ID] }, async (t) => {
      t.mock.quirks.silentTopics.add(TEAM);
      t.store.set(1, { nextAt: Date.now() - 1000 });
      await until('the run is over', () => t.store.runs(1)[0]?.state === 'done');
      await t.sessions.idle();
      const all = t.mock.messages.filter((m) => m.chat_id === TEAM);
      assert.equal(all.filter((m) => m.body.content.includes('由 pm-bob 安排')).length, 1);
      assert.match(t.store.runs(1)[0]?.topic?.thread ?? '', /^re:/);
    }));
});

for (const [name, make] of drivers) {
  describe(`D-101, joining the team group, and tools for chosen groups only: ${name}`, { concurrency: true }, () => {
    const plain = async (f: (t: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
      const t = await open();
      try {
        await f(t);
      } finally {
        t.sessions.stop();
        await t.sessions.idle();
        t.d.close();
      }
    };
    const open = async () => {
      const t = await setup(make);
      const feishu = 'mock' in t.d ? (t.d as Awaited<ReturnType<typeof feishuDriver>>).mock : undefined;
      const channel = t.d.adapter.name;
      feishu?.members.set(HALL, [['ou_carol', 'ops-carol']]);
      feishu?.members.set('oc_other', [['ou_out', '外组的人']]);
      t.grants.open(`${channel}:${HALL}`);
      const store = new ScheduleStore(t.db);
      const who = (n: string, id: string) => ({ channel, id: feishu ? id : n, name: n });
      const home = { space: feishu ? TEAM : 'main', thread: '' };
      const owner = who('pm-bob', 'on_pm');
      for (const [n, id] of [
        ['pm-bob', 'on_pm'],
        ['qa-amy', 'on_qa'],
      ] as const)
        await t.d.say('chat', who(n, id).name, '大家好', false);
      store.add({ state: 'active', owner, home, spec, fails: 0, createdAt: Date.now(), nextAt: Date.now() + 1e9 });
      store.setHall(HALL);
      await t.sessions.recover();
      return { ...t, store, who, feishu, home, channel };
    };

    it('INV-04, INV-14: "Join group" adds only the person who clicked and does not touch the task; people outside the original chat cannot get in', () =>
      plain(async ({ d, store, sessions, who, feishu }) => {
        store.wish(1, 'move', '管理员');
        await until('moved', () => store.get(1)?.movedTo === HALL);
        await sessions.idle();
        const inside = async (n: string) => (await d.adapter.space(HALL)).members.some((m) => m.name === n);
        store.set(1, { state: 'paused', nextAt: undefined, why: '由 pm-bob 暂停。' });
        assert.equal(await d.click('chat', 'pm-bob', 'join'), '正在邀请你加入群组');
        assert.equal(store.get(1)?.state, 'paused', 'a click by the requester does not resume it either');
        assert.equal(await d.click('chat', 'qa-amy', 'join'), '正在邀请你加入群组');
        await sessions.idle();
        assert.ok(await inside('qa-amy'));
        if (!feishu) return;
        const click = { id: 'out', thread: undefined, card: 'join:1', button: 'join' };
        sessions.handlers.click({ ...click, by: who('外组的人', 'on_out') });
        await sessions.idle();
        assert.equal(await inside('外组的人'), false);
        assert.match(d.dm('ou_out'), /仅限原来聊天的成员/);
      }));

    it('INV-04: a group with a tool for chosen groups only can neither move tasks out nor serve as the team group', () =>
      plain(async ({ store, grants, channel, home }) => {
        grants.registerTools([{ name: 'crm', level: 'named' }]);
        const refused = async (text: RegExp) => {
          store.wish(1, 'move', '管理员');
          await until('has a result', () => !!store.wishes()[0]?.trouble || !!store.get(1)?.movedTo);
          assert.match(store.wishes()[0]?.trouble ?? '', text);
        };
        grants.letUse(`${channel}:${home.space}`, 'crm', true);
        await refused(/原来的聊天.*仅指定群组的工具/);
        grants.letUse(`${channel}:${home.space}`, 'crm', false);
        grants.letUse(`${channel}:${HALL}`, 'crm', true);
        await refused(/公共群.*仅指定群组的工具.*换一个群组/);
      }));
  });
}
