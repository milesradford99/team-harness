// Members' computers outside private chats (D-134): in a group, in the thread of a topic group and in scheduled tasks.
// The session layer, the permission tables and the rules for computers are real; no computer is connected.
// Which permission covers what is in src/computers/permission.test.ts; a real agent on a real connection is in
// test/scenarios/computer-task.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Identity, ThreadRef, TurnRequest } from '../../src/contracts/index.ts';
import { APPROVER, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { pairedComputers } from '../support/computers-scene.ts';
import { DAILY, HOUR, sceneOn, use } from '../support/schedule-scene.ts';

after(removeDirs);

const terminal = (drivers[0] as (typeof drivers)[number])[1];
const bob: Identity = { channel: 'terminal', id: 'pm-bob', name: 'pm-bob' };
const MAC = 'pm-bob-mac';
const has = (r: TurnRequest | undefined, tool: string) => !!r?.tools?.some((t) => t.name === tool);

describe("D-134, members' computers outside private chats", { concurrency: true }, () => {
  it('INV-18, in a group: each task waits for its owner, whatever they allowed in private; nobody else can use it, and a sensitive group cannot at all', async () => {
    const pc = pairedComputers(bob);
    const t = await setup(terminal, { computers: pc.desk });
    const { d, db, executor, sessions, access } = t;
    pc.store.setAlways(pc.ids[0] as string, true);
    const tasks = () => executor.turns.filter((r) => r.computer);
    let [next, told, answered] = ['', '', ''];
    let asks = 1;
    executor.play = async (r) => {
      if (r.computer && asks-- > 0) return [{ question: '删掉吗', options: [{ label: '删' }, { label: '不删' }] }];
      if (!has(r, 'start_task')) return '做完了。';
      if (r.prompt.includes('删掉吗'))
        answered = await use(r, 'answer_task', { answer: '删' }).catch((e: Error) => e.message);
      const title = next;
      next = '';
      if (title) told = await use(r, 'start_task', { title, computer: MAC }).catch((e: Error) => `错误：${e.message}`);
      return '好。';
    };
    try {
      next = '偷看';
      await d.say('chat', 'qa-amy', '看看那台电脑', true);
      await until('refused', () => /They have no computer named/.test(told));
      next = '整理';
      await d.say('chat', 'pm-bob', '整理我的电脑', true);
      await until('asks the owner in private', () => /整理”需要使用电脑[\s\S]*群里所有人都能看到/.test(d.dm('pm-bob')));
      await sessions.idle();
      assert.equal(pc.checks.at(-1)?.from, 'shared');
      assert.equal(tasks().length, 0, 'nothing starts before the confirmation');
      assert.ok(!has(executor.turns.at(-1), 'manage_computer'), 'pairing stays in private chats');
      assert.match(await d.click({ dm: 'pm-bob' }, 'qa-amy', 'yes'), /仅 pm-bob 可以确认/);
      await d.click({ dm: 'pm-bob' }, 'pm-bob', 'yes');
      await until('works there', () => tasks().length === 1);
      await until('only the owner answers it', () => /only they can answer it/.test(answered));
      await sessions.idle();
      // Someone else speaking in its thread does not get the computer.
      const asked = pc.checks.length;
      await d.say('task1', 'qa-amy', '顺便看看他的桌面', true);
      await until('checked', () => pc.checks.length > asked);
      await sessions.idle();
      assert.equal(tasks().length, 1);
      // In the private chat the lasting permission covers what they ask for there, but not a task from the task page.
      next = '私下';
      await d.say('dm:pm-bob', 'pm-bob', '在我电脑上做', true);
      await until('works there at once', () => tasks().length === 2);
      await sessions.idle();
      assert.equal(pc.checks.at(-1)?.from, 'private');
      const at = db.prepare("SELECT thread_json FROM turns WHERE thread_json LIKE '%private%' ORDER BY id").get();
      const room = JSON.parse(String(at?.thread_json)) as ThreadRef;
      next = '页面';
      await sessions.inbox.ask(bob, room, '在我电脑上做', 'task-page:1');
      await until('asks', () => pc.checks.at(-1)?.from === 'unheard');
      await sessions.idle();
      assert.equal(tasks().length, 2);
      next = '再来';
      await d.say('chat', 'pm-bob', '再来一次', true);
      await until('the next task asks again', () => /再来”需要使用电脑/.test(d.dm('pm-bob')));
      await sessions.idle();
      access.sensitive = () => true;
      await d.click({ dm: 'pm-bob' }, 'pm-bob', 'yes');
      await until('refused in the thread', () => /能读敏感仓库的群/.test(d.printed?.() ?? ''));
      await sessions.idle();
      assert.equal(tasks().length, 2);
    } finally {
      sessions.stop();
      await sessions.idle();
      d.close();
    }
  });

  for (const reaches of [false, true])
    it(`in a topic ${reaches ? '(direct)' : '(sandbox)'}: the agent asks, the owner confirms for this topic, and the same request goes on there; declined, it stays on the server`, async () => {
      const pc = pairedComputers(bob);
      const t = await setup(terminal, { computers: pc.desk });
      const { d, executor, sessions } = t;
      executor.reaches = reaches;
      executor.play = async (r) => {
        if (r.computer || !r.prompt.endsWith('用我的电脑打包')) return '好了。';
        return (await use(r, 'use_computer', {}).catch((e: Error) => e.message)) ?? '';
      };
      const there = () => executor.turns.filter((r) => r.computer);
      try {
        await d.say('甲', 'pm-bob', '用我的电脑打包', true);
        await until('asks', () => /用我的电脑打包”需要使用电脑/.test(d.dm('pm-bob')));
        await sessions.idle();
        await d.click({ dm: 'pm-bob' }, 'pm-bob', 'no');
        await until('declined', () => /未允许/.test(d.brainTexts('甲').join('\n')));
        await d.say('甲', 'pm-bob', '那算了', true);
        await until('goes on', () => executor.turns.length === 2);
        await sessions.idle();
        assert.equal(there().length, 0);

        await d.say('乙', 'pm-bob', '用我的电脑打包', true);
        await sessions.idle();
        await d.click({ dm: 'pm-bob' }, 'pm-bob', 'yes');
        await until('works there', () => there().length === 1);
        await sessions.idle();
        const [first] = there();
        assert.match(first?.prompt ?? '', /用我的电脑打包$/);
        assert.equal(!!first?.resume, reaches, 'a conversation in the sandbox starts over on the computer');
        await d.say('乙', 'pm-bob', '继续', true);
        await until('goes on there without asking', () => there().length === 2);
        await sessions.idle();
        assert.ok(there()[1]?.resume);

        const before = executor.turns.length;
        await d.say('乙', 'qa-amy', '我也看看', true);
        // Direct: the others go on without the computer. Sandbox: the whole conversation is there, so they cannot.
        if (reaches) await until('answered here', () => executor.turns.length === before + 1);
        else await until('refused', () => /仅限 pm-bob/.test(d.brainTexts('乙').join('\n')));
        await sessions.idle();
        assert.equal(there().length, 2);
        await d.say('丙', 'qa-amy', '大家看看', true);
        await sessions.idle();
        const { length } = pc.checks;
        await d.say('丙', 'pm-bob', '用我的电脑打包', true);
        await sessions.idle();
        assert.equal(there().length, 2, 'another topic asks for itself');
        // In the sandbox the others could not continue it, so it does not even ask.
        assert.equal(pc.checks.length - length, reaches ? 1 : 0);
      } finally {
        sessions.stop();
        await sessions.idle();
        d.close();
      }
    });

  it('a scheduled task: confirmed once with the computer, only by the owner and only in the chat; waits for a disconnected one, then says so once; admins can only stop it', async () => {
    const pc = pairedComputers(bob);
    // Every day at the time it was 13 hours ago, so that a run from then is too late and the next one is far off.
    const ago = new Date(Date.now() - 13 * HOUR);
    const daily = { ...DAILY, cron: `${ago.getMinutes()} ${ago.getHours()} * * *`, computer: MAC };
    await sceneOn(terminal)(
      [],
      async (t) => {
        const { d, only, runs, sessions, store } = t;
        const there = () => runs().filter((r) => r.computer);
        assert.match(await t.draft('chat', 'qa-amy', daily), /They have no computer named/, "someone else's computer");
        await t.draft('chat', 'pm-bob', daily);
        assert.match(t.printed(), /以 pm-bob 的身份在“pm-bob-mac”上执行/);
        const [item] = (await sessions.inbox.list(bob)).items.filter((i) => i.kind === 'confirm');
        assert.deepEqual(
          item?.buttons.map((b) => b.value),
          ['no'],
          'the task page cannot confirm it',
        );
        const press = { op: 'task-page:1', basis: item?.basis ?? '' };
        assert.equal((await sessions.inbox.press(bob, item?.id ?? '', 'ok', press)).ok, false);
        assert.match(await d.click('chat', 'pm-bob', 'ok'), /已启用/);

        // Runs that are missed come first, since they are the older ones.
        pc.connect(false);
        for (const hours of [13, 12.9]) await t.due(hours * HOUR);
        assert.deepEqual(
          store.runs(only().id, 2).map((r) => r.state),
          ['missed', 'missed'],
        );
        await until('told in private', () => /没有及时恢复/.test(d.dm('pm-bob')));
        assert.equal(d.dm('pm-bob').match(/卡片 [^\n]*未运行|没有及时恢复/g)?.length, 1, d.dm('pm-bob'));
        store.set(only().id, { runFirst: true });
        await until('a run asked for now does not wait', () => /没有连接。请连接后再要求运行/.test(d.dm('pm-bob')));
        pc.connect(true);

        await t.due();
        assert.equal(there().length, 1, 'no further confirmation');
        assert.equal(pc.checks.at(-1)?.from, 'agreed');

        // Disconnected at the time: waits, and starts as soon as it is back.
        pc.connect(false);
        store.set(only().id, { nextAt: Date.now() - 1000 });
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(runs().length, 1);
        pc.connect(true);
        await until('runs once it is connected', () => there().length === 2);
        await sessions.idle();
        assert.equal(only().state, 'active');
        // It disconnects right at the start: that run failed, which is no reason to pause the task.
        const { check } = pc.desk;
        pc.desk.check = (...given) => ({ ...check(...given), ok: false, reason: '刚刚断开', away: true });
        await t.due();
        pc.desk.check = check;
        assert.deepEqual([only().state, only().fails, runs().length], ['active', 1, 2]);

        for (const what of ['run', 'model', 'move', 'bot'] as const) store.wish(only().id, what, APPROVER);
        await until('refused', () => store.wishes().every((w) => /只有本人能运行或修改/.test(w.trouble ?? '')));
        assert.equal(runs().length, 2);
        assert.equal(only().model, undefined);

        // Other words or another computer is another agreement.
        const { rev } = only().spec as { rev: number };
        await t.draft('chat', 'pm-bob', { id: only().id, computer: 'none' });
        await d.click('chat', 'pm-bob', 'ok');
        assert.notEqual(only().spec?.rev, rev);
        await t.due();
        assert.equal(runs().length, 3);
        assert.equal(there().length, 2);
      },
      { computers: pc.desk },
    );
  });
});
