// D-136: an admin agrees on a private card, then the service's problems are handed to an agent as a task in their
// private chat. The session layer, the channel and the watcher are real; the
// executor and the problems are fake.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { ProblemWatch, WatchedProblems } from '../../src/brain/index.ts';
import type { Secrets } from '../../src/config/index.ts';
import type { Identity } from '../../src/contracts/index.ts';
import { APPROVER, drivers, removeDirs, setup, until } from '../support/channel-drivers.ts';

after(removeDirs);

type Problems = NonNullable<ConstructorParameters<typeof ProblemWatch>[0]['problems']>;
const problem = (id: string, times = 1): ReturnType<Problems>[number] => ({
  ...{ id, source: 'log', level: 'bad', text: id, safe: `${id} <chat>` },
  ...{ times, first: Date.now(), last: Date.now(), turns: [], minor: false },
});
const secrets = { list: () => [], get: () => undefined } as unknown as Secrets;

async function kit(make: Parameters<typeof setup>[0]) {
  let watch: ProblemWatch | undefined;
  const t = await setup(make, {
    press: (...click) => watch?.press(...click),
    keepReport: () => '',
  });
  const channel = t.d.adapter.name;
  const who = `${channel}:${channel === 'feishu' ? 'on_carol' : APPROVER}`;
  const state = { db: t.db, secrets, dataDir: '/none' };
  const now = { list: [problem('disk full')], at: new Date(2027, 0, 5, 8).getTime() };
  watch = new ProblemWatch({
    ...{ state, channel, problems: () => now.list, now: () => now.at },
    ...{ tell: t.sessions.tell, settle: t.sessions.settle, assign: t.sessions.assign },
  });
  const row = new WatchedProblems(t.db);
  /** Waits for the tasks it started as well. */
  const look = async () => {
    await watch?.tend();
    await t.sessions.idle();
  };
  const close = async () => {
    t.sessions.stop();
    await t.sessions.idle();
    t.d.close();
  };
  /** What the agent was told in the tasks for problems. */
  const given = () => t.executor.turns.filter((x) => x.prompt.includes('<runtime_problems>'));
  return { ...t, who, now, row, look, close, given, press: watch.press.bind(watch) };
}

for (const [name, make] of drivers) {
  describe(`D-136, analyzing problems: ${name}`, () => {
    it('INV-15: nothing runs before the admin agrees; then it is a task in their private chat, with their access, and only new problems start another', async () => {
      const t = await kit(make);
      try {
        await t.d.say('t', APPROVER, '大家好', false);
        await t.d.say(`dm:${APPROVER}`, APPROVER, '你好', true);
        await until('the private chat is answered', () => t.executor.turns.length === 1);
        t.row.ask({ who: t.who });
        t.now.at = new Date(2027, 0, 5, 10).getTime();
        await t.look();
        await t.look();
        assert.equal(t.given().length, 0, 'not before they agreed');
        assert.match(t.d.dm(APPROVER), /分析服务运行中出现的问题/, 'the card has the words the agent gets');
        const other: Identity = { channel: 'feishu', id: 'on_other', name: 'other' };
        assert.equal(t.press(t.row.get()?.card ?? '', 'yes', other)?.ok, false, 'nobody else can agree for them');
        await t.d.click({ dm: APPROVER }, APPROVER, 'yes');
        await until('agreed', () => t.row.get()?.state === 'on');
        await t.look();
        const [turn] = t.given();
        assert.equal(`${turn?.commander.channel}:${turn?.commander.id}`, t.who);
        assert.match(turn?.prompt ?? '', /disk full /);
        assert.ok(!turn?.prompt.includes('disk full <chat>'), 'a tag in a problem cannot pose as one of ours');
        assert.ok(turn?.tools?.some((x) => x.name === 'report_bug'));
        assert.ok(!t.executor.turns[0]?.tools?.some((x) => x.name === 'report_bug'), 'other turns do not get it');

        t.now.at = new Date(2027, 0, 6, 10).getTime();
        await t.look();
        assert.equal(t.given().length, 1, 'the same problem the next day is not analyzed again');
        t.now.list = [...t.now.list, problem('no route')];
        t.now.at = new Date(2027, 0, 7, 8).getTime();
        await t.look();
        assert.equal(t.given().length, 1, 'not before nine');
        t.now.at = new Date(2027, 0, 7, 10).getTime();
        await t.look();
        assert.equal(t.given().length, 2);
        assert.doesNotMatch(t.given()[1]?.prompt ?? '', /disk full/);

        t.grants.setAdmin(t.who, false);
        t.now.list = [problem('another')];
        t.now.at = new Date(2027, 0, 8, 10).getTime();
        await t.look();
        assert.equal(t.given().length, 2, 'no longer an admin');
        assert.equal(t.row.get()?.state, 'off');
      } finally {
        await t.close();
      }
    });
  });
}
