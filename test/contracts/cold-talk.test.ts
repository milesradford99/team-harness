// D-130: before a long conversation that was idle for a while is loaded again, the requester chooses on the card of
// that request between a new conversation in the same thread and the earlier one, whatever started the turn. Both
// channels run the same script with a fake agent; the length it really records is in
// test/scenarios/turn-lifecycle.test.ts. Guards INV-03: nobody else can choose.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { TurnRequest } from '../../src/contracts/index.ts';
import { type Driver, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { FakeWatcher, PR, wait } from '../support/fake-forge.ts';

after(removeDirs);

const HOUR = 3600_000;
const ASKS = '换新对话，还是接着原来的对话？';
const said = (d: Driver, place: string) => d.brainTexts(place).join('\n');
const isFront = (r: TurnRequest) => !!r.readTools;
const use = async (req: TurnRequest, name: string, input: Record<string, unknown>) =>
  String(await req.tools?.find((t) => t.name === name)?.call(input as never));

describe('both channels at once', { concurrency: true }, () => {
  for (const [name, make] of drivers) {
    describe(`D-130, a long conversation after a pause: ${name}`, { timeout: 60_000, concurrency: true }, () => {
      type Scene = Awaited<ReturnType<typeof setup>> & {
        watcher: FakeWatcher;
        /** The session of the nth turn was this long, this many hours ago. */
        idle: (n: number, hours?: number, tokens?: number) => void;
        say: (text: string, user?: string) => Promise<void>;
        /** How many turns wait for someone to choose. */
        held: () => number;
      };
      const scene = async (f: (t: Scene) => Promise<void>) => {
        const watcher = new FakeWatcher();
        const t = await setup(make, { watcher });
        const idle: Scene['idle'] = (n, hours = 7, tokens = 384_000) =>
          void t.executor.contexts.set((t.executor.turns[n] as TurnRequest).sessionKey, {
            tokens,
            at: Date.now() - hours * HOUR,
          });
        const say: Scene['say'] = (text, user = 'pm-bob') => t.d.say('a', user, text, true);
        try {
          await t.sessions.recover();
          const held = () => t.db.prepare("SELECT 1 FROM turns WHERE status = 'held'").all().length;
          await f({ ...t, watcher, idle, say, held });
        } finally {
          t.sessions.stop();
          t.d.close();
        }
      };
      const ended = (t: Pick<Scene, 'executor'>, n: number) =>
        until(`turn ${n} ends`, () => !!t.executor.turns[n - 1]?.end);

      it('INV-03: only the requester can choose. A new conversation has no earlier session but the messages of the thread; the earlier one is resumed. Nobody chooses for others, whose question goes away once the conversation is in use again', () =>
        scene(async (t) => {
          const { d, executor, sessions, idle, say, held } = t;
          await say('修翻页');
          await ended(t, 1);
          await sessions.idle();
          idle(0);
          await say('顺便改成 50');
          await until('asks', () => said(d, 'a').includes(ASKS));
          assert.match(said(d, 'a'), /这个任务已停了 7 小时。接着原来的对话，要重新读入约 38 万 tokens/);
          assert.match(await d.click('a', 'qa-amy', 'talk:new'), /只有 pm-bob 可以选择/);
          await sessions.idle();
          assert.equal(executor.turns.length, 1, 'nothing runs before someone chose');
          sessions.opened('terminal:main');
          sessions.opened('feishu:oc_team');
          assert.doesNotMatch(said(d, 'a'), /群组已启用/, 'it does not wait for access');
          assert.match(await d.click('a', 'pm-bob', 'talk:new'), /正在继续/);
          // Feishu has removed the button by then.
          if (!('mock' in d)) assert.match(await d.click('a', 'pm-bob', 'talk:new'), /该操作已处理/);
          await ended(t, 2);
          await sessions.idle();
          const turn = executor.turns[1] as TurnRequest;
          const first = `s-${turn.sessionKey}`;
          const tools = (n: number) => executor.turns[n]?.tools?.map((x) => x.name) ?? [];
          assert.ok(!tools(0).includes('read_past'), 'nothing to look up in the first conversation');
          assert.match(turn.prompt, /search the earlier conversation with read_past/);
          executor.records.set(first, [{ at: Date.now(), kind: 'tool', text: 'Bash {}\nE1: 端口被占用' }]);
          assert.match(await use(turn, 'read_past', { keyword: 'e1' }), /端口被占用/);
          assert.equal(turn.resume, undefined);
          assert.equal(turn.sessionKey, executor.turns[0]?.sessionKey, 'the same working directory');
          assert.match(turn.prompt, /chose to start a new one[\s\S]*第 1 轮[\s\S]*顺便改成 50$/);
          assert.match(said(d, 'a'), /pm-bob 选择了换新对话/);
          // The model answered, so the choice is used up: the next long pause asks again.
          idle(0);
          const cards = () => d.brainTexts('a').filter((x) => x.includes(ASKS)).length;
          const before = cards();
          await say('改成 50');
          await until('asks', () => held() === 1);
          await say('标题用英文', 'qa-amy');
          await until('asks for both', () => held() === 2 && cards() >= before + 2);
          // The model has not answered in amy's turn, so pm-bob still has to choose for himself.
          await d.click('a', 'qa-amy', 'talk:keep');
          await ended(t, 3);
          await sessions.idle();
          assert.equal(executor.turns[2]?.commander.name, 'qa-amy');
          assert.deepEqual([executor.turns.length, held()], [3, 1]);
          await say('再补一句', 'qa-amy');
          await ended(t, 4);
          await sessions.idle();
          assert.equal(held(), 1, 'her own choice still counts for her');
          // Once it has answered, loading it again costs little, and his turn starts without a click.
          executor.act = async () => idle(0, 0);
          await say('好了', 'qa-amy');
          await ended(t, 6);
          await sessions.idle();
          executor.act = undefined;
          assert.equal(executor.turns[5]?.commander.name, 'pm-bob');
          assert.match(said(d, 'a'), /这段对话已重新用起来，无需再选/);
          for (const r of executor.turns.slice(2)) assert.equal(r.resume, `${first}-1`);
          assert.ok(tools(5).includes('read_past'), 'also in later turns');
          idle(0, 2);
          await say('看看进度');
          await until('asks again', () => said(d, 'a').includes('这个任务已停了 2 小时'));
          assert.equal(executor.turns.length, 6);
          await say('还有一句');
          const both = () => d.brainTexts('a').filter((x) => x.includes('这个任务已停了 2 小时')).length > 1;
          await until('asks about that as well', () => held() === 2 && both());
          await d.click('a', 'pm-bob', 'talk:keep');
          await ended(t, 8);
          await sessions.idle();
          idle(0, 3);
          // Replaced a second time: both earlier conversations can be looked up.
          await say('重来');
          await until('asks', () => held() === 1);
          await d.click('a', 'pm-bob', 'talk:new');
          await ended(t, 9);
          await sessions.idle();
          executor.records.set(`${first}-1`, [{ at: Date.now(), kind: 'said', text: 'E1 改用 8081' }]);
          const found = await use(executor.turns[8] as TurnRequest, 'read_past', { keyword: 'E1' });
          assert.match(found, /Conversation 1 of 2:[\s\S]*端口被占用[\s\S]*Conversation 2 of 2:[\s\S]*8081/);
          idle(0, 3);
          Object.assign(executor, { transcript: () => 'missing' });
          await say('算了', 'qa-amy');
          await until('one that cannot be continued anyway starts without asking', () => executor.turns.length === 10);
        }));

      it('passed on by the front and sent by another task: both hear that the requester has to choose first; the front can cancel all of it', () =>
        scene(async (t) => {
          const { d, db, executor, sessions, idle, held } = t;
          const told: string[] = [];
          executor.play = async (r) => {
            const text = /<message from="[^"]+">\n([\s\S]*)\n<\/message>$/.exec(r.prompt)?.[1];
            if (!isFront(r)) {
              if (r.prompt.includes('做导出'))
                told.push(await use(r, 'message_task', { task: 1, message: '改了接口' }));
              return '好了';
            }
            if (text?.startsWith('开')) await use(r, 'start_task', { title: text.slice(1) });
            if (text?.startsWith('转')) told.push(await use(r, 'send_to_task', { task: 1 }));
            if (text === '停') told.push(await use(r, 'stop_task', { task: 1 }));
            return text ? '好。' : 'NO_REPLY';
          };
          const tasks = () => executor.turns.filter((r) => !isFront(r));
          await d.say('chat', 'pm-bob', '开修翻页', true);
          await until('the task is done', () => said(d, 'task1').includes('好了'));
          await sessions.idle();
          idle(executor.turns.findIndex((r) => !isFront(r)));
          idle(0);
          await d.say('chat', 'pm-bob', '开做导出', true);
          await until('asks in its thread', () => said(d, 'task1').includes(ASKS));
          assert.match(told[0] ?? '', /its requester first has to choose/);
          await d.say('chat', 'pm-bob', '转给它', true);
          await until('passed on', () => told.length === 2);
          assert.match(told[1] ?? '', /has not started[\s\S]*asks pm-bob to choose/);
          await sessions.idle();
          assert.equal(tasks().length, 2, 'the first task did not run again');
          assert.equal(held(), 2);
          await d.say('chat', 'pm-bob', '停', true);
          await until('stopped', () => told.length === 3);
          assert.match(told[2] ?? '', /已停止/);
          assert.equal(held(), 0);
          const asking = db.prepare("SELECT 1 FROM replies WHERE json_extract(view_json, '$.waits[0].id') = 'cold'");
          assert.equal(asking.all().length, 0, 'nothing is left that could lapse later');
        }));

      it('woken by a pull request: asks and mentions the requester; still asked after a restart; lapses after 7 days', () =>
        scene(async (t) => {
          const { d, db, executor, sessions, watcher, idle, say } = t;
          let n = 0;
          executor.act = async (r) => {
            if (!n++) await wait(r, { what: 'checks', pr: PR, minutes: 60, next: '没过就接着修' });
            idle(0);
          };
          await say('修翻页');
          await ended(t, 1);
          await sessions.idle();
          watcher.now = { ...watcher.now, checks: 'failed' };
          await until('asks', () => said(d, 'a').includes(ASKS));
          await until('mentions them', () => /talk:new[\s\S]*需要你处理，请查看上方卡片/.test(said(d, 'a')));
          sessions.stop();
          const again = t.restart();
          await again.recover();
          await again.idle();
          assert.equal(executor.turns.length, 1);
          const { view_json: json } = db.prepare('SELECT view_json FROM replies').get() as { view_json: string };
          const view = JSON.parse(json);
          view.waits[0].at -= 8 * 24 * HOUR;
          db.prepare('UPDATE replies SET view_json = ?').run(JSON.stringify(view));
          await until('lapses', () => said(d, 'a').includes('7 天内没有选择，任务未执行'));
          assert.equal(executor.turns.length, 1);
          // The channel still talks to the process before the restart.
          const { commander: by, turnId } = executor.turns[0] as TurnRequest;
          const click = (button: string) =>
            again.handlers.click({ id: button, card: `reply:${turnId}`, button, by } as never);
          assert.ok(click('retry').ok);
          await until('asks again', () => t.held() === 1);
          idle(0, 0);
          assert.ok(click('talk:keep').ok);
          await ended(t, 2);
          assert.doesNotMatch(
            executor.turns[1]?.prompt ?? '',
            /The last run stopped|request it again/,
            'nothing was started before',
          );
          await again.idle();
          again.stop();
        }));
    });
  }
});
