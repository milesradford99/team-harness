// Scheduled tasks (D-101, D-103). Each channel runs the same script; the session layer and permission tables are real,
// and the model is replaced by written answers.
// No real waiting for the time: "when is the next run" is simply set to a moment ago.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { SessionStore } from '../../src/session/index.ts';
import { APPROVER, drivers, REPO, removeDirs, until } from '../support/channel-drivers.ts';
import {
  DAILY,
  type FeishuDriver,
  HOUR,
  type Play,
  pause,
  said,
  sceneOn,
  use,
  WRITES,
} from '../support/schedule-scene.ts';

after(removeDirs);

for (const [name, make] of drivers) {
  describe(`D-101, scheduled tasks: ${name}`, { concurrency: true }, () => {
    const scene = sceneOn(make);

    it('INV-15: the agent can only draft; it takes effect only when the requester confirms; each run is a new thread, with its conclusion on the line in the main chat', () => {
      let tried = '';
      const run: Play = async (r) => {
        tried = await use(r, 'schedule_task', DAILY).catch((e: Error) => e.message);
        return '合并了 3 个 PR。';
      };
      return scene([run], async (t) => {
        const { d, only, runs, sessions } = t;
        assert.match(await t.draft('chat', 'pm-bob', DAILY), /does not run before that/);
        const card = 'mock' in d ? said(d, 'chat') : t.printed();
        for (const words of ['每天 09:00', '接下来', '汇总昨天合并的 PR', '使用 pm-bob 的权限'])
          assert.ok(card.includes(words), words);
        assert.equal(only().state, 'draft');
        assert.match(await d.click('chat', 'qa-amy', 'try'), /仅 pm-bob 可以确认/);
        assert.equal(only().state, 'draft');
        assert.equal(runs().length, 0);
        assert.match(await d.click('chat', 'pm-bob', 'try'), /已启用/);
        await until('has a conclusion', () => said(d, 'chat').includes('合并了 3 个 PR'));
        await sessions.idle();
        assert.equal(runs()[0]?.commander.name, 'pm-bob');
        assert.match(runs()[0]?.prompt ?? '', /汇总昨天合并的 PR$/);
        assert.match(said(d, 'task1'), /合并了 3 个 PR/);
        assert.match(said(d, 'task1') + t.printed(), /由 pm-bob 安排/);
        assert.match(tried, /not started by the user/, 'a turn where nobody spoke cannot set one up');
        assert.equal(t.store.all().length, 1);
        await t.due();
        assert.equal(runs().length, 2);
        assert.match(runs()[1]?.prompt ?? '', /<last_result at=[^>]*>\n合并了 3 个 PR/);
        assert.notEqual(runs()[0]?.sessionKey, runs()[1]?.sessionKey);
      });
    });

    it("an old card cannot confirm new content; malformed ones and other people's cannot be changed, and it says what to do", () =>
      scene([], async (t) => {
        await t.draft('chat', 'pm-bob', DAILY);
        assert.match(await t.draft('chat', 'pm-bob', { id: 1, cron: '*/5 * * * *' }), /at least 15 minutes apart/);
        assert.match(await t.draft('chat', 'qa-amy', { id: 1, title: '改名' }), /Only pm-bob can change/);
        assert.match(await t.draft('chat', 'pm-bob', { ...DAILY, what: '长'.repeat(2001) }), /at most 2000 characters/);
        assert.match(await t.draft('dm:pm-bob', 'pm-bob', { id: 1, title: '改名' }), /no scheduled task #1/);
        const old = t.sessions.handlers.click;
        await t.draft('chat', 'pm-bob', { id: 1, what: '改成汇总周报' });
        const by = t.only().owner;
        const click = (id: string, card: string) => old({ id, thread: undefined, card, button: 'ok', by });
        assert.match(click('c1', 'plan:1.1').text, /已失效/);
        assert.ok(click('c2', 'plan:1.2').ok);
        assert.equal(t.only().spec?.what, '改成汇总周报');
      }));

    it('speaks only when there is news: nothing appears otherwise; a failure is reported, the same one only once; after 3 in a row it pauses until resumed', () =>
      scene([() => 'NO_REPLY', () => '发现 1 个新的告警。'], async (t) => {
        const { d, executor, only, store } = t;
        await t.draft('chat', 'pm-bob', { ...DAILY, report: 'news' });
        await d.click('chat', 'pm-bob', 'ok');
        const before = said(d, 'chat');
        await t.due();
        assert.equal(store.runs(1)[0]?.state, 'quiet');
        assert.doesNotMatch(said(d, 'chat').slice(before.length), /已完成|NO_REPLY|进行中/);
        await t.due();
        assert.match(said(d, 'chat'), /发现 1 个新的告警/);
        assert.match(said(d, 'task1'), /发现 1 个新的告警/);
        executor.broken = '模型不可用';
        await t.due();
        assert.match(said(d, 'task2'), /模型不可用/);
        await t.due();
        assert.equal(said(d, 'task3'), '', 'does not repeat the same failure');
        assert.equal(only().fails, 2);
        store.set(1, { nextAt: Date.now() - 1000 });
        await until('paused', () => only().state === 'paused');
        await until('explained in a private message', () => /已暂停[\s\S]*模型不可用/.test(d.dm('pm-bob')));
        executor.broken = '';
        assert.match(await d.click({ dm: 'pm-bob' }, 'pm-bob', 'resume'), /已启用/);
        assert.deepEqual([only().state, only().fails], ['active', 0]);
      }));

    it("INV-03, INV-12: an admin approves write access for the task, and it works only in the task's runs; changed content needs a new approval, a changed time does not", () =>
      scene([], async (t) => {
        const { d, only, access, executor } = t;
        const writes = (r: TurnRequest) => {
          const { sessionKey, turnId, commander } = r;
          const need = { kind: 'resource', ref: REPO, access: 'write' } as const;
          return access.authorize({ sessionKey, turnId, commander, need, request: 'git push' }).decision === 'allow';
        };
        const could: boolean[] = [];
        executor.act = async (r) => void could.push(writes(r));
        const draft = await t.draft('chat', 'pm-bob', { ...DAILY, writes: WRITES });
        assert.match(draft, /needs an admin's approval/);
        assert.deepEqual(could, [false], 'the turn that set it up does not have it');
        await d.click('chat', 'pm-bob', 'ok');
        assert.equal(only().state, 'asking');
        await until('an admin got a private message', () => d.dm(APPROVER).includes('申请写入权限'));
        assert.match(await d.click({ dm: APPROVER }, 'qa-amy', 'yes'), /仅管理员可以批准/);
        assert.equal(only().state, 'asking');
        assert.match(await d.click({ dm: APPROVER }, APPROVER, 'yes'), /已批准/);
        assert.equal(only().state, 'active');
        await t.due();
        assert.equal(could.at(-1), true);

        const n = could.length;
        await d.say('task1', 'pm-bob', '再补一句', true);
        await until('did it', () => could.length > n);
        await t.sessions.idle();
        assert.equal(could.at(-1), false, 'what they say later in the thread needs approval as usual');

        await t.draft('chat', 'pm-bob', { id: 1, cron: '0 10 * * *' });
        await d.click('chat', 'pm-bob', 'ok');
        assert.equal(only().state, 'active');
        await t.due();
        assert.equal(could.at(-1), true);

        await t.draft('chat', 'pm-bob', { id: 1, what: '改成别的事' });
        await d.click('chat', 'pm-bob', 'ok');
        assert.equal(only().state, 'asking', 'the content changed, so the earlier approval does not count');
      }));

    it('skips and reminds once while the last run waits for someone; does not make up for one missed long ago; does not run twice after a restart', () =>
      scene([() => [{ question: '发给谁？', options: [], multiSelect: false }] as unknown as Question[]], async (t) => {
        const { d, store } = t;
        // This moment was 13 hours ago and comes again in 11: whatever the time of the test, the latest one is over 12
        // hours old.
        const planned = new Date(Date.now() - 13 * HOUR);
        const cron = `${planned.getUTCMinutes()} ${planned.getUTCHours()} * * *`;
        await t.draft('chat', 'pm-bob', { ...DAILY, cron, timezone: 'UTC' });
        await d.click('chat', 'pm-bob', 'ok');
        await t.due();
        assert.equal(store.runs(1)[0]?.state, 'waiting');
        await t.due();
        await t.due(500);
        const told = d.brainTexts('task1').filter((x) => x.includes('还在等你处理')).length;
        assert.equal(told, 1);
        assert.deepEqual(
          store.runs(1).map((r) => r.state),
          ['skipped', 'skipped', 'waiting'],
        );
        await d.say('task1', 'pm-bob', '发给 qa-amy', true);
        await t.sessions.idle();
        store.set(1, { nextAt: planned.getTime() });
        await until('recorded as missed', () => store.runs(1).some((r) => r.state === 'missed'));
        t.sessions.stop();
        const again = t.restart();
        const n = t.runs().length;
        await again.recover();
        await pause(200);
        await again.idle();
        assert.equal(t.runs().length, n);
        again.stop();
      }));

    it('INV-04, INV-14: pauses when the group can no longer be used, and tells the person who set it up privately, not in the group', () =>
      scene([], async (t) => {
        const { d, db, only, store } = t;
        await t.draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'ok');
        db.exec(`DELETE FROM relations WHERE relation = 'reader'`);
        const before = said(d, 'chat');
        store.set(1, { nextAt: Date.now() - 1000 });
        await until('paused', () => only().state === 'paused');
        await t.sessions.idle();
        await until('explained in a private message', () => d.dm('pm-bob').includes('已暂停'));
        assert.equal(said(d, 'chat'), before);
        assert.equal(t.runs().length, 0);
      }));

    it("pausing, resuming, skipping, running now and deleting with the tool; nobody else's can be touched, but admins can pause and delete them", () =>
      scene([], async (t) => {
        const { d, executor, only } = t;
        await t.draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'ok');
        const change = async (user: string, action: string) => {
          let result = '';
          const { play } = executor;
          executor.play = async (r) => {
            if (r.prompt.includes('This is an automatic run')) return '照常。';
            result = await use(r, 'change_schedule', { id: 1, action }).catch((e: Error) => `错误：${e.message}`);
            return result;
          };
          await d.say('chat', user, action, true);
          await until('changed', () => !!result);
          await t.sessions.idle();
          executor.play = play;
          return result;
        };
        assert.match(await change('qa-amy', 'pause'), /只有 pm-bob 可以修改/);
        assert.match(await change('pm-bob', 'pause'), /已暂停/);
        assert.match(await change('pm-bob', 'resume'), /已启用/);
        assert.match(await change('pm-bob', '停一下'), /action must be one of/);
        assert.equal(only().skip, undefined);
        assert.match(await change('pm-bob', 'skip'), /已跳过/);
        await t.due();
        assert.equal(t.runs().length, 0);
        assert.match(await change('pm-bob', 'run'), /即将开始运行/);
        await until('ran once', () => t.runs().length === 1);
        assert.match(await change(APPROVER, 'delete'), /已删除/);
        assert.equal(only(), undefined);
      }));

    it("INV-14: speaking in a run's thread carries on that run's conversation; during the run it is handled separately and not merged in", () => {
      const { promise: ended, resolve: finish } = Promise.withResolvers<void>();
      const run: Play = async () => {
        await ended;
        return '先这样。';
      };
      return scene([run], async (t) => {
        const { d, executor } = t;
        await t.draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'try');
        await until(
          'running, with its thread open',
          () => t.runs().length === 1 && (said(d, 'task1') + t.printed()).includes('由 pm-bob 安排'),
        );
        await d.say('task1', 'pm-bob', '第二个 PR 是谁提的', true);
        await pause(200);
        const [handed, started] = [executor.added.length, executor.turns.length];
        finish();
        assert.deepEqual([handed, started], [0, 2], 'not handed to the running turn, and not started at the same time');
        await until('carries on answering', () => executor.turns.length === 3);
        await t.sessions.idle();
        const [first, next] = executor.turns.slice(1) as unknown as [TurnRequest, TurnRequest];
        assert.match(said(d, 'task1'), /先这样/);
        assert.match(next.prompt, /第二个 PR 是谁提的/);
        assert.equal(next.sessionKey, first.sessionKey);
        assert.ok(next.tools?.some((x) => x.name === 'schedule_task'));
      });
    });

    it("moving to the team group: a task from someone's private chat needs their consent; they are added to the group and results go there; when the group is unavailable, results go back and admins are told; it can move back", () =>
      scene([], async (t) => {
        const { d, db, grants, store, only } = t;
        const hall = 'mock' in d ? 'oc_hall' : 'hall';
        const channel = d.adapter.name;
        const inHall = () =>
          ('mock' in d
            ? (d as FeishuDriver).mock.textsOf((d as FeishuDriver).mock.main(hall))
            : d.brainTexts('hall/chat')
          ).join('\n');
        if ('mock' in d) (d as FeishuDriver).mock.members.set(hall, [['ou_carol', APPROVER]]);
        grants.open(`${channel}:${hall}`);
        await d.say('chat', 'pm-bob', '大家好', false);
        await t.draft('dm:pm-bob', 'pm-bob', DAILY);
        await d.click('dm:pm-bob', 'pm-bob', 'ok');
        const wish = (what: 'move' | 'back') => store.wish(1, what, 'ops-carol');
        wish('move');
        await until('says there is no team group yet', () => /还没有选择/.test(store.wishes()[0]?.trouble ?? ''));
        store.setHall(hall);
        wish('move');
        await until("asks for the person's consent", () => d.dm('pm-bob').includes('是否将定时任务'));
        assert.equal(only().movedTo, undefined);
        assert.match(store.wishes()[0]?.trouble ?? '', /等待 pm-bob 同意/);
        assert.match(await d.click({ dm: 'pm-bob' }, 'qa-amy', 'yes'), /仅 pm-bob 可以决定/);
        assert.equal(await d.click({ dm: 'pm-bob' }, 'pm-bob', 'yes'), '已同意');
        await until('moved', () => only().movedTo === hall);
        await t.sessions.idle();
        assert.equal(store.wishes().length, 0);
        assert.ok(
          (await d.adapter.space(hall)).members.some((m) => m.name === 'pm-bob'),
          'adds them to the group',
        );
        assert.match(said(d, 'dm:pm-bob') + d.dm('pm-bob') + t.printed(), /以后每次运行的结果都发到/);
        await t.due();
        assert.match(inHall(), /照常/);
        assert.equal(
          store.runs(1)[0]?.main.private,
          undefined,
          'runs in the group, so no longer counts as a private chat',
        );

        db.exec(`DELETE FROM relations WHERE relation = 'reader' AND subject LIKE '%${hall}'`);
        const before = said(d, 'dm:pm-bob');
        await t.due();
        assert.match(said(d, 'dm:pm-bob').slice(before.length), /照常/);
        await until('tells an admin', () => d.dm(APPROVER).includes('团队公共群现在不能使用'));
        wish('back');
        await until('moved back', () => only().movedTo === undefined);
        await t.sessions.idle();
        assert.match(said(d, 'dm:pm-bob'), /已移回/);
      }));

    it('INV-04: one set up in a group that reads sensitive repositories cannot move to the team group, and it says why', () =>
      scene([], async ({ d, grants, store, only, draft }) => {
        const [here, hall] = 'mock' in d ? ['feishu:oc_team', 'oc_hall'] : ['terminal:main', 'hall'];
        if ('mock' in d) (d as FeishuDriver).mock.members.set(hall, [['ou_carol', APPROVER]]);
        grants.open(`${d.adapter.name}:${hall}`);
        await draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'ok');
        grants.setLevel(REPO, 'sensitive');
        grants.grant(here, 'read', WRITES);
        store.setHall(hall);
        store.wish(1, 'move', 'ops-carol');
        await until('has a result', () => !!store.wishes()[0]?.trouble || !!only().movedTo);
        assert.match(store.wishes()[0]?.trouble ?? '', /敏感资源/);
        assert.equal(only().movedTo, undefined);
      }));

    it('only the agreed run is skipped; a one-time task past its time ends after being resumed and run once', () =>
      scene([], async (t) => {
        const { d, only, store, sessions } = t;
        await t.draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'ok');
        store.set(1, { skip: true });
        // The service was down for a few days: the run to skip is long gone, and this is a later one.
        await t.due(72 * HOUR);
        assert.deepEqual(
          store.runs(1).filter((r) => r.state === 'skipped'),
          [],
        );
        const { cron: _, ...once } = DAILY;
        await t.draft('chat', 'pm-bob', { ...once, title: '提醒', at: '2099-01-01 09:00' });
        await d.click('chat', 'pm-bob', 'ok');
        const s = only();
        assert.ok(s.spec && s.id === 2);
        const past = { ...s.spec, when: { at: '2020-01-01 09:00', zone: s.spec.when.zone } };
        store.set(2, { spec: past, state: 'paused', nextAt: undefined });
        const click = (button: string) =>
          sessions.handlers.click({ id: button, thread: undefined, card: 'schedule:2', button, by: s.owner });
        assert.match(click('resume').text, /计划时间已过/);
        assert.equal(click('resume-try').ok, true);
        await until('ran', () => store.runs(2)[0]?.state === 'done');
        assert.equal(only().state, 'ended');
      }));

    it("INV-15: a turn that carries on after a result or another task's message cannot set one up; one that carries on a user's message after a restart can", () =>
      scene([], async (t) => {
        await t.d.say('chat', 'pm-bob', '以后每天汇总一下', true);
        await until('all done', () => t.executor.turns.length === 1);
        await t.sessions.idle();
        const book = new SessionStore(t.db);
        const asked = book.withStatus('done').at(-1);
        assert.ok(asked);
        let last = asked;
        for (const [kind, ok] of [
          ['wake:1', false],
          [`restart:${asked.id}`, true],
        ] as const) {
          t.sessions.stop();
          let result = '';
          t.executor.play = async (r) => {
            result = await use(r, 'schedule_task', DAILY).catch((e: Error) => e.message);
            return '好。';
          };
          last = { ...last, id: book.follow(asked, kind, '接着做') as number };
          const again = t.restart();
          await again.recover();
          await until(kind, () => !!result);
          await again.idle();
          again.stop();
          assert.match(result, ok ? /Drafted/ : /not started by the user/, kind);
        }
        // What carries on after the restart is the turn started by the result, where still nobody spoke.
        const wake = book.withStatus('done').find((x) => x.messageId === 'wake:1');
        let result = '';
        t.executor.play = async (r) => {
          result = await use(r, 'schedule_task', DAILY).catch((e: Error) => e.message);
          return '好。';
        };
        book.follow(asked, `restart:${wake?.id}`, '接着做');
        const again = t.restart();
        await again.recover();
        await until('carried on', () => !!result);
        await again.idle();
        again.stop();
        assert.match(result, /not started by the user/);
      }));

    it('INV-03: when the content is changed or deleted in the middle of a run, carrying on that run does not use the access approved for the new content', () =>
      scene([], async (t) => {
        const { d, access, executor, store, only } = t;
        const could: boolean[] = [];
        executor.act = async ({ sessionKey, turnId, commander }) => {
          const need = { kind: 'resource', ref: REPO, access: 'write' } as const;
          const v = access.authorize({ sessionKey, turnId, commander, need, request: 'git push' });
          could.push(v.decision === 'allow');
        };
        const approve = async () => {
          await d.click('chat', 'pm-bob', 'ok');
          await until(
            'the request arrived',
            () => only().state === 'asking' && d.dm(APPROVER).includes('申请写入权限'),
          );
          await t.sessions.idle();
          assert.match(await d.click({ dm: APPROVER }, APPROVER, 'yes'), /已批准/);
        };
        await t.draft('chat', 'pm-bob', { ...DAILY, writes: WRITES });
        await approve();
        await t.due();
        assert.equal(could.at(-1), true);
        const book = new SessionStore(t.db);
        const run = book.turn(store.runs(1)[0]?.turnId as number);
        assert.ok(run);
        const goOn = async (kind: string) => {
          const n = could.length;
          book.follow(run, kind, '接着做');
          const again = t.restart();
          await again.recover();
          await until(kind, () => could.length > n);
          await again.idle();
          again.stop();
          return could.at(-1);
        };
        assert.equal(await goOn('wake:1'), true, 'carrying on is still the same run');
        await t.draft('chat', 'pm-bob', { id: 1, what: '改成别的事' });
        await approve();
        assert.equal(await goOn('wake:2'), false);
        await t.due();
        assert.equal(could.at(-1), true, 'runs of the new content have it');
        const now = store.runs(1)[0];
        store.set(1, { state: 'deleted' });
        const latest = book.turn(now?.turnId as number);
        assert.ok(latest);
        const n = could.length;
        book.follow(latest, 'wake:3', '接着做');
        const again = t.restart();
        await again.recover();
        await until('carried on', () => could.length > n);
        await again.idle();
        again.stop();
        assert.equal(could.at(-1), false, 'gone after deleting');
      }));

    it('recording a run and queueing it both happen or neither does; the last conclusion is still there after many skipped runs', () =>
      scene([() => '合并了 7 个 PR。'], async (t) => {
        const { d, db, store, only } = t;
        await t.draft('chat', 'pm-bob', DAILY);
        await d.click('chat', 'pm-bob', 'ok');
        await t.due();
        const main = only().home;
        for (let i = 1; i <= 60; i++)
          store.begin({ scheduleId: 1, plannedAt: Date.now() + i, state: 'skipped', main, rev: 1 });
        db.exec(`CREATE TRIGGER broken BEFORE INSERT ON turns WHEN NEW.message_id LIKE 'schedule:%'
          BEGIN SELECT RAISE(ABORT, '正好停了'); END`);
        store.set(1, { nextAt: Date.now() - 1000 });
        await pause(200);
        assert.equal(store.current(1), undefined, 'no run is left that would never end');
        db.exec('DROP TRIGGER broken');
        await until('started again', () => t.runs().length === 2);
        await t.sessions.idle();
        assert.match(t.runs()[1]?.prompt ?? '', /<last_result at=[^>]*>\n合并了 7 个 PR/);
      }));

    it('when a request to extend access early is rejected, it does not ask again before the expiry', () =>
      scene([], async (t) => {
        const { d, grants, only, sessions } = t;
        const asks = () =>
          'mock' in d
            ? (d as FeishuDriver).mock
                .dm('ou_carol')
                .filter((m) => (d as FeishuDriver).mock.cardOf(m).includes('即将到期')).length
            : t
                .printed()
                .split('\n')
                .filter((l) => l.startsWith(`[私聊 ${APPROVER}]`) && l.includes('即将到期')).length;
        const me = 'mock' in d ? 'feishu:on_pm' : 'terminal:pm-bob';
        grants.grant(me, 'write', WRITES, 3);
        await t.draft('chat', 'pm-bob', { ...DAILY, writes: WRITES });
        await d.click('chat', 'pm-bob', 'ok');
        assert.equal(only().state, 'active');
        sessions.stop();
        const by = { ...only().owner, id: 'mock' in d ? 'on_carol' : APPROVER, name: APPROVER };
        const look = async () => {
          const again = t.restart();
          await again.recover();
          await pause(150);
          await again.idle();
          again.stop();
          return again;
        };
        const again = await look();
        assert.equal(only().asked?.length, 1);
        const n = asks();
        assert.ok(n > 0);
        const card = `job:1.${only().spec?.version}`;
        assert.equal(again.handlers.click({ id: 'r', thread: undefined, card, button: 'reject', by }).ok, true);
        await again.idle();
        await look();
        assert.deepEqual([only().asked, only().state], [undefined, 'active']);
      }));
  });
}
