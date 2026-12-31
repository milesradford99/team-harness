// After the front desk hands out or passes on a task, every task name in its reply links to that task's thread (D-69).
// The service adds the links; the front desk does not write them.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { TurnRequest } from '../../src/contracts/index.ts';
import { type Driver, drivers, feishuDriver, removeDirs, setup, stopped, until } from '../support/channel-drivers.ts';

after(removeDirs);

type Feishu = Awaited<ReturnType<typeof feishuDriver>>;
type Scene = Awaited<ReturnType<typeof setup>>;

const use = async (r: TurnRequest, name: string, input: Record<string, unknown>) =>
  r.tools?.find((t) => t.name === name)?.call(input as never);
/** What the person said in this turn; task notices have none. */
const wordsIn = (r: TurnRequest) => /<message [^>]*>\n(.*)\n<\/message>$/.exec(r.prompt)?.[1];

/**
 * The tasks that can be opened from the reply containing words: their names and which thread each is. The terminal has
 * no separate cards, so it looks at everything printed.
 */
function entrances(d: Driver, place: string, words: string): string[] {
  if (!('mock' in d))
    return d.brainTexts(place).flatMap((l) => {
      const [, name, n] = /^打开“(.+)”的话题：\/thread task(\d+)$/.exec(l) ?? [];
      return name ? [`${name} ${n}`] : [];
    });
  const { mock } = d as Feishu;
  const card = d.brainTexts(place).find((x) => x.includes(words)) ?? '';
  return [...card.matchAll(/\[([^[\]]+)\]\(([^)]+)\)/g)].map(([, name, url]) => {
    const q = new URL(url as string).searchParams;
    const thread = q.get('openthreadid') ?? '';
    // The first message in a thread is -1, and replies below count from 0.
    const at = Number(q.get('thread_position'));
    assert.ok(at >= 0 && at <= mock.thread(thread).length - 2, `${name} goes to message ${at}`);
    return `${name} ${mock.opened.indexOf(thread) + 1}`;
  });
}

const scene = async (
  make: () => Driver | Promise<Driver>,
  front: (r: TurnRequest, said: string | undefined) => Promise<string>,
  f: (t: Scene & { say: (place: string, text: string, tasks: number) => Promise<void> }) => Promise<void>,
  o: Parameters<typeof setup>[1] = {},
) => {
  const t = await setup(make, o);
  const { d, executor, sessions } = t;
  executor.play = async (r) => (r.readTools ? front(r, wordsIn(r)) : '做完了');
  /** Says something and waits until there have been that many task turns and everything is quiet. */
  const say = async (place: string, text: string, tasks: number) => {
    await d.say(place, 'pm-bob', text, true);
    await until(`${text}: done`, () => executor.turns.filter((r) => !r.readTools).length === tasks);
    await sessions.idle();
  };
  try {
    await f({ ...t, say });
  } finally {
    d.close();
  }
};

for (const [name, make] of drivers) {
  const feishu = make === feishuDriver;
  describe(`task names in the front desk's reply open their threads: ${name}`, {
    timeout: 60_000,
    concurrency: true,
  }, () => {
    for (const place of ['chat', 'dm:pm-bob'])
      it(`${place}: links are there for new and passed-on tasks, for several in one message, and whether or not the front desk spoke`, () =>
        scene(
          make,
          async (r, said) => {
            if (said === '两件事') {
              await use(r, 'start_task', { title: '修复翻页' });
              await use(r, 'start_task', { title: '排查[对账]慢' });
              return '两件都在做了。';
            }
            if (said) await use(r, 'send_to_task', { task: 2 });
            if (said !== '都补充') return 'NO_REPLY';
            await use(r, 'send_to_task', { task: 2 });
            await use(r, 'send_to_task', { task: 1 });
            return '好，都转过去了。';
          },
          async ({ d, say }) => {
            // Only someone who has spoken in the terminal is a group member and can chat privately.
            await d.say('t', 'pm-bob', '大家好', false);
            const [one, two] = ['修复翻页 1', feishu ? '排查&#91;对账&#93;慢 2' : '排查[对账]慢 2'];
            await say(place, '两件事', 2);
            assert.deepEqual(entrances(d, place, '两件都在做了'), [one, two]);
            await say(place, '都补充', 4);
            await say(place, '补充一句', 5);
            if (!feishu) return assert.deepEqual(entrances(d, place, ''), [one, two, two, one, two]);
            assert.deepEqual(entrances(d, place, '好，都转过去了'), [two, one], 'one link per task');
            assert.deepEqual(
              entrances(d, place, '已转给任务'),
              [two],
              'also there when the front desk said nothing and the service wrote the reply',
            );
            const rows = d.brainTexts(place).filter((x) => x.includes(' · 已完成'));
            assert.equal(rows.length, 2, 'no extra line for the task');
          },
        ));

    it('also there in the note when the front desk timed out and the service made it a task', () =>
      scene(
        make,
        (r, said) => (said ? stopped(r).then(() => '') : Promise.resolve('NO_REPLY')),
        async ({ d, say }) => {
          await say('chat', '都查一遍', 1);
          assert.deepEqual(entrances(d, 'chat', '已转为后台任务'), ['都查一遍 1']);
        },
        { frontLimitMs: 300 },
      ));

    it("a new task handed out while reporting another's result: both can be opened, and passing on to the one being reported does not repeat it", () =>
      scene(
        make,
        async (r, said) => {
          if (said) await use(r, 'start_task', { title: '查对账慢' });
          else if (/Task #1 "/.test(r.prompt) && !r.prompt.includes('title="修对账慢"')) {
            await use(r, 'start_task', { title: '修对账慢' });
            await use(r, 'send_to_task', { task: 1 });
            return '原因是缺少索引，正在修。';
          }
          return 'NO_REPLY';
        },
        async ({ d, say }) => {
          await say('chat', '查完就修', 3);
          assert.deepEqual(entrances(d, 'chat', '原因是缺少索引'), ['查对账慢 1', '修对账慢 2']);
        },
      ));

    it('still there on the reply that comes after a service restart', () => {
      let stuck = true;
      return scene(
        make,
        async (r, said) => {
          if (said && !r.prompt.includes('The service restarted')) {
            await use(r, 'start_task', { title: '修复翻页' });
            if (stuck) await new Promise(() => {});
          }
          return said ? '已经在做了。' : 'NO_REPLY';
        },
        async ({ d, executor, restart }) => {
          await d.say('chat', 'pm-bob', '修翻页', true);
          await until('the link is there', () => entrances(d, 'chat', '正在处理').length === 1);
          await until('the task is done', () => executor.turns.some((r) => !r.readTools && r.end));
          stuck = false;
          const again = restart();
          await again.recover();
          await again.idle();
          assert.deepEqual(entrances(d, 'chat', '已经在做了'), ['修复翻页 1']);
        },
      );
    });
  });
}

describe('Feishu groups without threads', { timeout: 60_000, concurrency: true }, () => {
  it("there is no thread to open: the front desk's reply is shown as usual, without links", () =>
    scene(
      feishuDriver,
      async (r, said) => {
        if (said) await use(r, 'start_task', { title: '修复翻页' });
        return 'NO_REPLY';
      },
      async ({ d, say }) => {
        (d as Feishu).mock.noTopics.add('oc_team');
        await say('chat', '修翻页', 1);
        const reply = d.brainTexts('chat').find((x) => x.includes('已开始处理：修复翻页'));
        assert.ok(reply);
        assert.doesNotMatch(reply, /applink|\]\(/);
      },
    ));
});
