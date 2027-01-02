// D-101, scheduled tasks on the task page: only their owner can see and click them, and a click goes through the same
// entry as the card in the chat; permanent write access is approved only on the card in the chat (INV-20). Both
// channels run the same script with a fake executor.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Identity, InboxItem, TurnRequest } from '../../src/contracts/index.ts';
import { type Schedule, ScheduleStore, type Spec } from '../../src/session/index.ts';
import { APPROVER, drivers, REPO, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

const DAILY = { title: '每日汇总', what: '汇总昨天合并的 PR', cron: '0 9 * * *' };
const FEISHU: Record<string, string> = { 'qa-amy': 'on_qa', 'pm-bob': 'on_pm', [APPROVER]: 'on_carol' };
const page = { invite: async () => {}, leave: () => 0 };
let ops = 0;

for (const [name, make] of drivers) {
  describe(`D-101, scheduled tasks on the task page: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    /** plays is the answer for each run; when used up, it answers "照常" (as usual). */
    const scene = async (plays: string[], f: (t: Awaited<ReturnType<typeof hands>>) => Promise<void>) => {
      const t = await hands(plays);
      try {
        await f(t);
        await t.sessions.idle();
      } finally {
        t.sessions.stop();
        await t.sessions.idle();
        t.d.close();
      }
    };

    const hands = async (plays: string[]) => {
      const t = await setup(make, { taskPage: page });
      const store = new ScheduleStore(t.db);
      const { inbox } = t.sessions;
      let input: Record<string, unknown> | undefined;
      const front: TurnRequest[] = [];
      t.executor.play = async (r) => {
        if (r.prompt.includes('This is an automatic run')) {
          const said = plays.shift() ?? '照常';
          if (said === '出错') throw new Error('模型服务无响应');
          return said;
        }
        front.push(r);
        const now = input;
        input = undefined;
        if (now) await r.tools?.find((x) => x.name === 'schedule_task')?.call(now as never);
        return '好。';
      };
      await t.sessions.recover();
      const who = (n: string): Identity => ({
        channel: t.d.adapter.name,
        id: t.d.adapter.name === 'feishu' ? (FEISHU[n] ?? n) : n,
        name: n,
      });
      const list = async (n: string) => (await inbox.list(who(n))).items;
      const plan = async (n: string) => (await list(n)).find((i) => i.id.startsWith('schedule:')) as InboxItem;
      const only = () => store.all().at(-1) as Schedule;
      return {
        ...{ ...t, store, inbox, who, list, plan, only, front },
        async draft(n: string, more: object = {}) {
          input = { ...DAILY, ...more };
          await t.d.say('chat', n, '以后每天汇总一下', true);
          await until('drafted', () => !input && !!store.all().at(-1)?.draft);
          await t.sessions.idle();
        },
        press: (n: string, i: InboxItem, button: string) =>
          inbox.press(who(n), i.id, button, { op: `task-page:${++ops}`, basis: i.basis }),
        async due() {
          const [at, before] = [Date.now() - 1000, store.runs(only().id)[0]?.id];
          store.set(only().id, { nextAt: at });
          await until('the run is over', () => {
            const [r] = store.runs(only().id);
            return !!r?.endedAt && r.id !== before;
          });
          await t.sessions.idle();
        },
      };
    };

    it('INV-20: others can neither see nor click; confirming, skipping, pausing, resuming and deleting on the task page works as in the chat', () =>
      scene([], async ({ draft, plan, list, press, only, inbox, who, store }) => {
        await draft('pm-bob');
        const asked = await plan('pm-bob');
        assert.deepEqual([asked.kind, asked.title, asked.often], ['confirm', '每日汇总', '每天 09:00']);
        const seen = await inbox.open(who('pm-bob'), asked.id);
        assert.match(seen?.lines.join('\n') ?? '', /要做的事：汇总昨天合并的 PR/);
        assert.deepEqual(await list('qa-amy'), []);
        assert.equal(await inbox.open(who('qa-amy'), asked.id), undefined);
        assert.equal((await press('qa-amy', asked, 'ok')).ok, false);
        assert.equal(only().state, 'draft');

        assert.equal((await press('pm-bob', asked, 'ok')).ok, true);
        assert.equal(only().state, 'active');
        assert.equal(
          (await press('pm-bob', asked, 'ok')).ok,
          false,
          'the page still showed what it looked like before the confirmation',
        );
        const on = await plan('pm-bob');
        assert.deepEqual([on.kind, on.next], ['scheduled', only().nextAt]);
        assert.equal((await press('pm-bob', on, 'skip')).ok, true);
        assert.equal(only().skip, true);
        assert.match((await plan('pm-bob')).line, /将跳过下一次/);
        assert.equal((await press('pm-bob', await plan('pm-bob'), 'pause')).ok, true);
        const off = await plan('pm-bob');
        assert.deepEqual([off.kind, off.line], ['resting', '由 pm-bob 暂停。']);
        assert.equal((await press('pm-bob', off, 'resume')).ok, true);
        assert.equal(only().state, 'active');
        const { spec } = only();
        const when = { on: { from: { id: 'app:x', name: '行情助手' }, words: ['急涨'], max: 5 }, zone: 'UTC' };
        const shown = async () => inbox.open(who('pm-bob'), (await plan('pm-bob')).id);
        assert.match((await shown())?.lines.join('\n') ?? '', /不写入任何仓库/);
        store.set(only().id, { spec: { ...spec, when } as Spec });
        const waits = await shown();
        assert.match(waits?.lines.join('\n') ?? '', /行情助手[\s\S]*只读/);
        assert.ok(!waits?.buttons.some((x) => x.value === 'run'), 'no message to work on yet (D-135)');
        store.set(only().id, { state: 'paused' });
        assert.deepEqual(
          (await shown())?.buttons.map((x) => x.value),
          ['delete', 'resume'],
          'nor to run first',
        );
        store.set(only().id, { spec });
        assert.ok((await shown())?.buttons.some((x) => x.value === 'resume-try'));
        store.set(only().id, { state: 'active' });
        assert.equal((await press('pm-bob', await plan('pm-bob'), 'delete')).ok, true);
        assert.deepEqual(await list('pm-bob'), []);
      }));

    it('INV-20: confirming on the task page gives no permanent write access; the request to an admin cannot be approved on their task page, only on the card in the chat', () =>
      scene([], async ({ draft, plan, list, press, only, inbox, who, sessions }) => {
        await draft('pm-bob', { writes: `${REPO.system}/${REPO.name}` });
        const asked = await plan('pm-bob');
        const seen = await inbox.open(who('pm-bob'), asked.id);
        assert.match(seen?.lines.join('\n') ?? '', /确认后需由管理员批准/);
        assert.equal((await press('pm-bob', asked, 'ok')).ok, true);
        assert.equal(only().state, 'asking');
        await sessions.idle();
        assert.equal((await plan('pm-bob')).kind, 'colleague');
        const card = (await list(APPROVER)).find((i) => i.id.startsWith('card:job:')) as InboxItem;
        assert.deepEqual([card.kind, card.buttons], ['approve', []]);
        assert.equal((await press(APPROVER, card, 'yes')).ok, false);
        assert.equal(only().state, 'asking');
        const click = { id: 'x', thread: undefined, card: card.id.slice('card:'.length), button: 'yes' };
        const done = sessions.handlers.click({ ...click, by: who(APPROVER) });
        assert.equal(done.ok, true, done.text);
        assert.equal(only().state, 'active');
      }));

    it('INV-20: an admin confirming on the task page does not give the task permanent write access either; when their own is about to expire, a separate request is sent', () =>
      scene([], async ({ draft, plan, press, only, who, grants, db, sessions }) => {
        const me = `${who(APPROVER).channel}:${who(APPROVER).id}`;
        // They first had write access that expires in a few days, and became an admin later.
        grants.setAdmin(me, false);
        grants.grant(me, 'write', `${REPO.system}/${REPO.name}`, 3);
        grants.setAdmin(me, true);
        await draft(APPROVER, { writes: `${REPO.system}/${REPO.name}` });
        assert.equal((await press(APPROVER, await plan(APPROVER), 'ok')).ok, true);
        await sessions.idle();
        assert.equal(only().state, 'active');
        assert.deepEqual(db.prepare("SELECT * FROM relations WHERE subject LIKE 'job:%'").all(), []);
      }));

    it("Needs you has only the latest result, under the task's name; runs without news do not appear; run records can be opened", () =>
      scene(['合并了 3 个 PR', '合并了 5 个 PR', 'NO_REPLY'], async (t) => {
        await t.draft('pm-bob', { report: 'news' });
        await t.press('pm-bob', await t.plan('pm-bob'), 'ok');
        await t.due();
        await t.due();
        const mine = async () => (await t.list('pm-bob')).filter((i) => i.kind === 'result');
        assert.deepEqual(
          (await mine()).map((i) => [i.title, i.line]),
          [['每日汇总', '合并了 5 个 PR']],
        );
        await t.due();
        assert.equal((await mine()).length, 1);
        const d = await t.inbox.open(t.who('pm-bob'), (await t.plan('pm-bob')).id);
        assert.deepEqual(
          d?.runs?.map((r) => r.line),
          ['没有新内容', '合并了 5 个 PR', '合并了 3 个 PR'],
        );
        assert.equal(d?.runs?.[0]?.id, undefined);
        const old = await t.inbox.open(t.who('pm-bob'), d?.runs?.[2]?.id ?? '');
        assert.equal(old?.answer, '合并了 3 个 PR');
      }));

    it('one that was paused automatically is listed once with the reason; a message on the task page goes to the original chat, where the front desk drafts the change', () =>
      scene([], async ({ draft, plan, list, press, store, only, inbox, who, front, sessions, d }) => {
        await draft('pm-bob');
        await press('pm-bob', await plan('pm-bob'), 'ok');
        const why = '连续 3 次运行失败。';
        store.set(only().id, { state: 'paused', auto: true, why, nextAt: undefined });
        const item = await plan('pm-bob');
        assert.deepEqual([item.kind, item.line], ['halted', why]);
        assert.equal((await list('pm-bob')).filter((i) => i.title.includes('每日汇总')).length, 1);
        const { ok } = await inbox.say(who('pm-bob'), item.id, '改到 10 点', 'say-1');
        assert.equal(ok, true);
        await until('the front desk got it', () =>
          /修改定时任务 #1「每日汇总」：改到 10 点/.test(front.at(-1)?.prompt ?? ''),
        );
        await sessions.idle();
        assert.match(d.brainTexts('chat').join('\n'), /pm-bob 在任务页发送：修改定时任务 #1/);
        assert.equal((await inbox.say(who('qa-amy'), item.id, '删掉', 'say-2')).ok, false);
      }));

    it('when a draft has just expired and was not cleared yet, the buttons and what they do agree', () =>
      scene([], async ({ draft, plan, press, store, only, sessions }) => {
        await draft('pm-bob');
        await press('pm-bob', await plan('pm-bob'), 'ok');
        const { spec } = only();
        assert.ok(spec);
        sessions.stop();
        const old = { ...spec, version: 2, at: Date.now() - 25 * 3600_000 };
        store.set(only().id, { state: 'paused', nextAt: undefined, draft: old });
        const item = await plan('pm-bob');
        assert.equal(item.kind, 'resting');
        assert.deepEqual([(await press('pm-bob', item, 'resume')).ok, only().state], [true, 'active']);
      }));
  });
}
