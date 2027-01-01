// Contract tests for tasks that need their owner (D-96): sorted by the records, they go away only after "Got it", and
// actions on the web page follow the same permissions as clicks in the chat (INV-20).
// Both channels run the same script; the executor and the code platform are fake. Sign-in, encryption and ports are in
// test/scenarios/task-page.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type {
  ChangeState,
  ChangeWatcher,
  Identity,
  InboxItem,
  Question,
  TaskPageDesk,
  ThreadRef,
  TurnRequest,
} from '../../src/contracts/index.ts';
import {
  APPROVER,
  type Driver,
  drivers,
  OPEN,
  type Played,
  REPO,
  removeDirs,
  setup,
  until,
} from '../support/channel-drivers.ts';

after(removeDirs);

const PR = 'https://forge.test/acme/order-service/pull/7';
const ASK: Question[] = [
  {
    question: '要不要兼容旧接口？',
    multiSelect: false,
    options: [
      { label: '兼容', description: '' },
      { label: '不兼容', description: '' },
    ],
  },
];
const MORE: Question[] = [
  { question: '到哪一版？', options: [{ label: 'v1' }, { label: 'v2' }] },
  { question: '还要什么？', options: [{ label: '测试' }, { label: '文档' }], multiSelect: true },
];
const said = (d: Driver, place: string) => d.brainTexts(place).join('\n');
/** The IDs of these people in the mock Feishu. */
const FEISHU: Record<string, string> = { 'qa-amy': 'on_qa', 'pm-bob': 'on_pm', [APPROVER]: 'on_carol' };
let ops = 0;

class TaskPage implements TaskPageDesk {
  readonly invited: { who: Identity; room: ThreadRef }[] = [];
  readonly left: Identity[] = [];
  async invite(who: Identity, room: ThreadRef) {
    this.invited.push({ who, room });
  }
  leave(who: Identity) {
    return this.left.push(who);
  }
}

for (const [name, make] of drivers) {
  describe(`D-96, Needs you: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    /** play decides how the task answers; pr is what the pull request looks like on the code platform. */
    const scene = async (
      play: ((r: TurnRequest) => Promise<string> | Played) | undefined,
      f: (t: Awaited<ReturnType<typeof setup>> & ReturnType<typeof hands>) => Promise<void>,
      pr?: ChangeState,
      more: Parameters<typeof setup>[1] = {},
    ) => {
      const taskPage = new TaskPage();
      const watcher: ChangeWatcher = {
        find: (url) =>
          url === PR ? { ref: { system: 'forge', name: 'acme/order-service' }, number: 7, url } : undefined,
        look: async () => ({ ...(pr as ChangeState) }),
      };
      const t = await setup(make, { watcher, taskPage, ...more });
      if (play) t.executor.play = async (r) => play(r);
      try {
        await f({ ...t, ...hands(t, taskPage) });
        await t.sessions.idle();
      } finally {
        t.d.close();
      }
    };

    const hands = (t: Awaited<ReturnType<typeof setup>>, taskPage: TaskPage) => {
      const who = (n: string): Identity => ({
        channel: t.d.adapter.name,
        id: t.d.adapter.name === 'feishu' ? (FEISHU[n] ?? n) : n,
        name: n,
      });
      const list = async (n: string) => (await t.sessions.inbox.list(who(n))).items;
      const only = async (n: string): Promise<InboxItem> => {
        const all = await list(n);
        assert.equal(all.length, 1, JSON.stringify(all));
        return all[0] as InboxItem;
      };
      return {
        ...{ taskPage, who, list, only },
        kinds: async (n: string) => (await list(n)).map((i) => i.kind).join(),
        press: (
          n: string,
          i: InboxItem,
          button: string,
          picked?: Record<string, string[]>,
          typed?: Record<string, string>,
        ) =>
          t.sessions.inbox.press(who(n), i.id, button, {
            ...{ op: `task-page:${++ops}`, basis: i.basis },
            ...(picked && { picked }),
            ...(typed && { typed }),
          }),
        ask: async (n: string, text: string, turns: number) => {
          await t.d.say('a', n, text, true);
          await until(`turn ${turns}`, () => !!t.executor.turns[turns - 1]?.end);
          await t.sessions.idle();
        },
      };
    };

    it('a result goes away only when its owner clicks, and clicks from others do nothing; the card in the chat and the page show the same state; it can be undone', () =>
      scene(
        () => '报表已生成\n\n共 1,284 行。',
        async ({ d, ask, only, press, list, sessions }) => {
          await ask('pm-bob', '导出上月报表', 1);
          const item = await only('pm-bob');
          assert.deepEqual([item.kind, item.title, item.line], ['result', '导出上月报表', '报表已生成']);
          assert.deepEqual(await list('qa-amy'), []);
          assert.match(said(d, 'a'), /知道了/);
          assert.match(await d.click('a', 'qa-amy', 'seen'), /仅 .*bob 可以确认/);
          assert.equal((await press('qa-amy', item, 'seen')).ok, false);
          assert.equal((await only('pm-bob')).kind, 'result');

          assert.match(await d.click('a', 'pm-bob', 'seen'), /已确认/);
          await sessions.idle();
          const seen = await only('pm-bob');
          assert.equal(seen.kind, 'done');
          if ('mock' in d) assert.doesNotMatch(d.brainTexts('a').at(-1) ?? '', /知道了/, 'the button is gone');
          assert.equal((await press('pm-bob', seen, 'unseen')).ok, true);
          assert.equal((await only('pm-bob')).kind, 'result');
          assert.equal((await press('pm-bob', item, 'seen')).ok, true);
          assert.equal((await only('pm-bob')).kind, 'done');
        },
      ));

    it('another message after viewing: the new result appears again, and "Got it" on an outdated view does not count', () =>
      scene(
        (r) => (r.prompt.includes('再查') ? '补查好了' : '查好了'),
        async ({ ask, only, press }) => {
          await ask('pm-bob', '查退款规则', 1);
          const first = await only('pm-bob');
          await press('pm-bob', first, 'seen');
          await ask('pm-bob', '再查一下退订', 2);
          const next = await only('pm-bob');
          assert.deepEqual([next.kind, next.line], ['result', '补查好了']);
          assert.equal((await press('pm-bob', { ...next, basis: first.basis }, 'seen')).ok, false);
          assert.equal((await only('pm-bob')).kind, 'result');
        },
      ));

    it('INV-20: only the person asked can answer on the page; the task then carries on, and the chat says what was chosen', () =>
      scene(
        (r) => {
          if (r.prompt.includes('The answer to the questions you just asked')) return '已兼容';
          return r.prompt.includes('The answer to the question you just asked')
            ? { said: '能兼容', questions: MORE }
            : ASK;
        },
        async ({ d, who, ask, only, press, executor, sessions }) => {
          await ask('pm-bob', '修翻页', 1);
          const item = await only('pm-bob');
          assert.deepEqual([item.kind, item.line], ['answer', '要不要兼容旧接口？']);
          assert.deepEqual(
            item.buttons.map((b) => b.label),
            ['兼容', '不兼容'],
          );
          assert.equal((await press('qa-amy', item, 'pick:0:0')).ok, false);
          assert.equal((await press('pm-bob', item, 'pick:0:0')).ok, true);
          await until('carries on', () => !!executor.turns[1]?.end);
          await sessions.idle();
          assert.equal(executor.turns[1]?.commander.id, item && executor.turns[0]?.commander.id);
          assert.match(said(d, 'a'), /回答了：兼容/);

          const next = await only('pm-bob');
          const detail = await sessions.inbox.open(who('pm-bob'), next.id);
          assert.equal(detail?.answer, '能兼容', 'the answer given with the questions');
          assert.deepEqual(
            [detail?.form?.fields.map((f) => f.label), next.buttons],
            [['到哪一版？', '还要什么？'], []],
          );
          assert.equal((await press('pm-bob', next, 'submit', { q0: ['0'] })).ok, false);
          assert.equal((await press('pm-bob', next, 'submit', { q0: ['0'], q1: ['0', '1'] }, { q1: '示例' })).ok, true);
          await until('carries on', () => !!executor.turns[2]?.end);
          await sessions.idle();
          assert.match(executor.turns[2]?.prompt ?? '', /- 到哪一版？ v1\n- 还要什么？ 测试、文档 \(they added\) 示例/);
          assert.equal((await only('pm-bob')).kind, 'result');
        },
      ));

    it('INV-20: the page can only approve once; permanent buttons are neither shown nor accepted; people who cannot approve do not see it', () =>
      scene(undefined, async ({ d, who, list, kinds, press, wantsWrite, executor, sessions, grants }) => {
        await d.say('a', 'pm-bob', '改一下 sleep=300', true);
        await until('start', () => executor.turns.length === 1);
        wantsWrite(0);
        await until('done', () => !!executor.turns[0]?.end);
        await sessions.idle();
        assert.deepEqual([await kinds('pm-bob'), await kinds('qa-amy')], ['colleague', '']);
        const [card] = await list(APPROVER);
        assert.ok(card);
        assert.deepEqual([card.kind, card.buttons.map((b) => b.value)], ['approve', ['once', 'reject']]);
        const open = await sessions.inbox.open(who(APPROVER), card.id);
        assert.doesNotMatch(JSON.stringify(open), /长期批准/);
        const before = JSON.stringify(grants.admins());
        assert.equal((await press(APPROVER, card, 'person')).ok, false);
        assert.equal((await press('pm-bob', card, 'once')).ok, false);
        assert.equal(executor.turns.length, 1);
        assert.equal((await press(APPROVER, card, 'once')).ok, true);
        await until('runs again automatically', () => executor.turns.length === 2);
        await sessions.idle();
        assert.equal(JSON.stringify(grants.admins()), before);
        assert.deepEqual([await kinds(APPROVER), await kinds('pm-bob')], ['', 'result']);
      }));

    it(`a result reported by the front desk in the main chat: "Got it" on that card settles the task; the front desk's own casual answers are not tasks`, () => {
      const front = async (r: TurnRequest) => {
        if (/Status: 已完成/.test(r.prompt)) return '翻页修好了，可以合并。';
        if (r.prompt.includes('在吗')) return '在的。';
        await r.tools?.find((x) => x.name === 'start_task')?.call({ title: '修复翻页' } as never);
        return 'NO_REPLY';
      };
      return scene(
        (r) => (r.readTools ? front(r) : '已修复'),
        async ({ d, list, only, sessions }) => {
          await d.say('chat', 'pm-bob', '在吗', true);
          await until('a casual answer', () => said(d, 'chat').includes('在的'));
          await sessions.idle();
          assert.deepEqual(await list('pm-bob'), []);
          assert.doesNotMatch(said(d, 'chat'), /知道了/);

          await d.say('chat', 'pm-bob', '修一下翻页', true);
          await until('reported', () => said(d, 'chat').includes('可以合并'));
          await sessions.idle();
          assert.deepEqual([(await only('pm-bob')).kind, (await only('pm-bob')).title], ['result', '修复翻页']);
          assert.match(await d.click('chat', 'qa-amy', 'seen'), /仅 .*bob 可以确认/);
          assert.match(await d.click('chat', 'pm-bob', 'seen'), /已确认/);
          await sessions.idle();
          assert.deepEqual(
            (await list('pm-bob')).filter((i) => i.kind !== 'done'),
            [],
          );
        },
      );
    });

    it('waiting to retry after an interruption counts as in progress, says what it waits for and can be stopped; only when the retries fail does it need a decision', () => {
      const outages = { kindOf: () => 'service' as const, up: () => true };
      return scene(
        undefined,
        async ({ d, executor, only, press, sessions }) => {
          executor.broken = '模型服务无响应，请稍后重试';
          await d.say('a', 'pm-bob', '查一下', true);
          await until('is waiting', () => said(d, 'a').includes('稍后自动重试'));
          const waiting = await only('pm-bob');
          assert.equal(waiting.kind, 'working');
          assert.match(waiting.line, /稍后自动重试/);
          assert.deepEqual(
            waiting.buttons.map((b) => b.value),
            ['stop'],
          );
          await sessions.recover();
          await until('no more retries', () => said(d, 'a').includes('已自动重试 1 次，仍未成功'));
          await sessions.idle();
          assert.equal((await only('pm-bob')).kind, 'failed');
          assert.equal((await press('pm-bob', waiting, 'stop')).ok, false);
          sessions.stop();
        },
        undefined,
        { outages, retryAfterMs: [300] },
      );
    });

    it('INV-20: for permanent matters such as enabling a group, the page only says to handle them in the chat, and refuses a click', () =>
      scene(
        undefined,
        async ({ d, list, press, grants }) => {
          await d.say('a', 'pm-bob', '查一下', true);
          let card: InboxItem | undefined;
          for (let n = 0; n < 100 && !card; n++) {
            await new Promise((r) => setTimeout(r, 50));
            [card] = await list(APPROVER);
          }
          assert.ok(card);
          assert.deepEqual([card.kind, card.buttons, card.line], ['approve', [], '请在聊天的卡片上处理。']);
          const before = JSON.stringify(grants.why(REPO.name));
          assert.equal((await press(APPROVER, card, 'open')).ok, false);
          assert.equal(JSON.stringify(grants.why(REPO.name)), before);
        },
        undefined,
        { opened: false },
      ));

    it("a failure needs the owner's decision and can be retried on the page; one put off for later stays away until then, or until there is a new result", () =>
      scene(undefined, async ({ ask, only, press, executor, sessions }) => {
        await ask('pm-bob', '查 fail-once', 1);
        const item = await only('pm-bob');
        assert.deepEqual([item.kind, item.line], ['failed', '模型服务无响应，请稍后重试']);
        await press('pm-bob', item, 'later:0');
        const later = await only('pm-bob');
        assert.deepEqual([later.kind, later.from], ['later', 'failed']);
        assert.equal((await press('pm-bob', later, 'retry')).ok, true);
        await until('ran another turn', () => !!executor.turns[1]?.end);
        await sessions.idle();
        assert.equal((await only('pm-bob')).kind, 'result');
      }));

    it("carrying on from the page: the words go to the thread first, permissions are still the person's own, and nobody can speak in someone else's task", () =>
      scene(
        () => '好了',
        async ({ d, who, ask, only, executor, sessions }) => {
          await ask('pm-bob', '修翻页', 1);
          const { id } = await only('pm-bob');
          assert.equal((await sessions.inbox.say(who('qa-amy'), id, '删掉它', 'task-page:x')).ok, false);
          assert.equal((await sessions.inbox.say(who('pm-bob'), id, '再补个测试', 'task-page:y')).ok, true);
          await until('carries on', () => !!executor.turns[1]?.end);
          await sessions.idle();
          assert.equal(executor.turns.length, 2);
          assert.equal(executor.turns[1]?.commander.name, 'pm-bob');
          assert.match(said(d, 'a'), /pm-bob 在任务页发送：.*再补个测试/);
        },
      ));

    for (const [what, state, createdAt, kind] of [
      ['还开着', 'open', Date.now() + 60_000, 'review'],
      ['已合并', 'merged', Date.now() + 60_000, 'done'],
      ['早就有了，只是提到', 'open', 1, 'result'],
    ] as const)
      it(`the PR in the result, ${what}: goes to ${kind}, and is gone after 7 days only if that is settled`, () =>
        scene(
          () => `改好了：${PR}`,
          async ({ ask, kinds, grants, db }) => {
            grants.register('forge', ['acme/order-service'], []);
            await ask('pm-bob', '修翻页', 1);
            assert.equal(await kinds('pm-bob'), kind);
            db.exec("UPDATE turns SET created_at = '2020-01-01', started_at = '2020-01-01', ended_at = '2020-01-01'");
            const later = kind === 'done' ? '' : kind;
            assert.deepEqual([await kinds('pm-bob'), await kinds('pm-bob')], [later, later]);
          },
          { ...OPEN, state, checks: 'passed', createdAt },
        ));

    it("when someone else asked something in the same thread, this person's item is still there", () =>
      scene(
        (r) => (r.commander.name === 'pm-bob' ? ASK : '覆盖率 80%'),
        async ({ ask, kinds }) => {
          await ask('pm-bob', '修翻页', 1);
          await ask('qa-amy', '覆盖率多少', 2);
          assert.deepEqual([await kinds('pm-bob'), await kinds('qa-amy')], ['answer', 'result']);
        },
      ));

    it('INV-04: once a group is disabled, its tasks can be neither seen nor acted on from the page, which only says how many are not listed', () =>
      scene(
        () => ASK,
        async ({ who, ask, sessions, db, executor }) => {
          await ask('pm-bob', '修翻页', 1);
          db.exec("DELETE FROM relations WHERE relation = 'reader'");
          assert.deepEqual(await sessions.inbox.list(who('pm-bob')), { items: [], hidden: 1 });
          assert.deepEqual(await sessions.inbox.search(who('pm-bob'), '翻页'), []);
          const id = 'reply:1';
          assert.equal(await sessions.inbox.open(who('pm-bob'), id), undefined);
          assert.equal((await sessions.inbox.press(who('pm-bob'), id, 'pick:0:0', { op: 'x', basis: 0 })).ok, false);
          assert.equal((await sessions.inbox.say(who('pm-bob'), id, '继续', 'y')).ok, false);
          assert.equal(executor.turns.length, 1);
        },
      ));

    it('pinning is per thread: it survives new results and affects only that person; search finds items older than 7 days, by words in the answer too', () =>
      scene(
        (r) => (r.prompt.includes('报表') ? '共 1,284 行' : '好了'),
        async ({ d, who, ask, only, press, list, sessions, db, executor }) => {
          const find = async (n: string, text: string) =>
            (await sessions.inbox.search(who(n), text)).map((i) => i.title);
          await ask('pm-bob', '导出报表', 1);
          assert.equal((await press('qa-amy', await only('pm-bob'), 'pin')).ok, false);
          assert.equal((await press('pm-bob', await only('pm-bob'), 'pin')).ok, true);
          await ask('pm-bob', '按城市再分一下', 2);
          const again = await only('pm-bob');
          assert.deepEqual([again.title, again.pinned], ['按城市再分一下', true]);
          await press('pm-bob', again, 'unpin');
          assert.equal((await only('pm-bob')).pinned, undefined);

          await d.say('b', 'pm-bob', '导出报表', true);
          await until('another one', () => !!executor.turns[2]?.end);
          await sessions.idle();
          await press('pm-bob', (await list('pm-bob')).find((i) => i.title === '导出报表') as InboxItem, 'seen');
          await sessions.idle();
          db.exec(
            "UPDATE turns SET created_at = '2020-01-01', started_at = '2020-01-01', ended_at = '2020-01-01' WHERE id = 3",
          );
          assert.deepEqual(
            (await list('pm-bob')).map((i) => i.title),
            ['按城市再分一下'],
          );
          assert.deepEqual(await find('pm-bob', '1,284 报表'), ['导出报表']);
          assert.deepEqual([await find('pm-bob', '没有的'), await find('pm-bob', ' ')], [[], []]);
          assert.deepEqual(await find('qa-amy', '报表'), []);
        },
      ));

    it('INV-04: tasks in a group that reads sensitive repositories cannot be found by searching their content', () =>
      scene(
        () => '密码在保险箱',
        async ({ d, who, ask, sessions, grants }) => {
          const find = async (text: string) => (await sessions.inbox.search(who('pm-bob'), text)).map((i) => i.title);
          await ask('pm-bob', '查数据库', 1);
          assert.deepEqual([await find('保险箱'), await find('数据库')], [['查数据库'], ['查数据库']]);
          grants.setLevel(REPO, 'sensitive');
          grants.grant(
            d.adapter.name === 'feishu' ? 'feishu:oc_team' : 'terminal:main',
            'read',
            `${REPO.system}/${REPO.name}`,
          );
          assert.deepEqual([await find('保险箱'), await find('数据库')], [[], []]);
        },
      ));

    it('/tasks: gives the link only in a private chat, and says so in a group; off signs out', () =>
      scene(undefined, async ({ d, taskPage }) => {
        await d.say('a', 'pm-bob', '/tasks', true);
        await until('explains', () => /请私聊机器人发送 \/tasks/.test(said(d, 'a')));
        await d.say('dm:pm-bob', 'pm-bob', '/tasks', true);
        await until('sent', () => taskPage.invited.length === 1);
        assert.equal(taskPage.invited[0]?.who.name, 'pm-bob');
        assert.equal(taskPage.invited[0]?.room.private, true);
        await d.say('dm:pm-bob', 'pm-bob', '/tasks off', true);
        await until('exit', () => /已退出全部 1 台设备/.test(said(d, 'dm:pm-bob')));
      }));
  });
}
