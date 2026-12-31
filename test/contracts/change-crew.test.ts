// Contract tests for changing the configuration while running (D-109): a turn in progress uses the old one to the end,
// everything started later uses the new one, and the change is complete only when nobody uses the old one.
// Both channels run the same script with a fake executor; the real service is in the scenario test hot-reload.test.ts.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

for (const [name, make] of drivers) {
  describe(`D-109, changing the configuration while running: ${name}`, { timeout: 60_000, concurrency: true }, () => {
    const scene = async (f: (t: Awaited<ReturnType<typeof setup>>) => Promise<void>) => {
      const t = await setup(make);
      try {
        await f(t);
      } finally {
        t.d.close();
      }
    };

    it('INV-19: work in progress finishes with the old one and gets follow-up messages too; new work uses the new one; the change is complete when all is done', () =>
      scene(async ({ d, executor: old, sessions, another }) => {
        await d.say('a', 'pm-bob', '修翻页 hear sleep=600', true);
        await until('started', () => old.turns.length === 1);
        const { executor: now, crew } = another();
        let left = false;
        void sessions.change({ crew }).then(() => {
          left = true;
        });
        await d.say('b', 'qa-amy', '查导出', true);
        await until('the new turn is done', () => !!now.turns[0]?.end);
        assert.equal(left, false, 'the old one is still in use');
        await d.say('a', 'pm-bob', '每页条数也改成 50', true);
        await until('the one in progress is done', () => !!old.turns[0]?.end);
        await sessions.idle();
        assert.match(old.added[0]?.a.text ?? '', /每页条数也改成 50/);
        assert.deepEqual([old.turns.length, now.turns.length, now.added.length], [1, 1, 0]);
        await until('nobody uses the old one any more', () => left);
        await d.say('a', 'pm-bob', '再改一处', true);
        await until('the same thread goes on with the new one', () => !!now.turns[1]?.end);
        await sessions.idle();
      }));

    it('INV-19: when the configuration changes while the group is being looked up before a start, it is looked up again with the new one and never lands on the old', () =>
      scene(async ({ d, executor: old, sessions, another }) => {
        const look = d.adapter.space.bind(d.adapter);
        const asked = Promise.withResolvers<void>();
        const go = Promise.withResolvers<void>();
        let looks = 0;
        d.adapter.space = async (...where) => {
          looks++;
          asked.resolve();
          await go.promise;
          return look(...where);
        };
        await d.say('a', 'pm-bob', '修翻页', true);
        await asked.promise;
        const { executor: now, crew } = another();
        const done = sessions.change({ crew });
        const before = looks;
        go.resolve();
        await until('uses the new one', () => !!now.turns[0]?.end);
        await done;
        await sessions.idle();
        assert.equal(old.turns.length, 0);
        assert.ok(looks > before, 'looked up again');
      }));

    it('with no task running, the change is complete right away', () =>
      scene(async ({ sessions, another }) => {
        await sessions.change({ crew: another().crew });
      }));
  });
}
