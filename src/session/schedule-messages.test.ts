// D-135: what happens with each message that could start a task. The rules run here on real tables with a clock set by
// the test; that the channels, the agent and the gateway are connected to them is in test/contracts.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import type { Card, HistoryMessage, Identity } from '../contracts/index.ts';
import type { ReplyView } from './reply-view.ts';
import { ScheduleMessageStore } from './schedule-message-store.ts';
import { ScheduleMessages, type ScheduleMessagesOptions } from './schedule-messages.ts';
import { ScheduleNotifier } from './schedule-notify.ts';
import { ScheduleRuns, type ScheduleRunsOptions } from './schedule-runs.ts';
import { type RunState, ScheduleStore } from './schedule-store.ts';
import { SessionStore, type Turn } from './store.ts';

const MIN = 60_000;
/** Noon, so that nothing here crosses midnight by accident. */
const NOON = new Date(2027, 0, 4, 12).getTime();
const HOME = { space: 'g', thread: '' };
const BOB: Identity = { channel: 'x', id: 'bob', name: 'bob' };
const FROM = { id: 'app:etf', name: 'etf' };

function kit({ max = 20, admins = ['x:carol'] } = {}) {
  const db = new DatabaseSync(':memory:');
  const sessions = new SessionStore(db);
  const store = new ScheduleStore(db);
  const messages = new ScheduleMessageStore(db);
  const chat = new Map<string, HistoryMessage>();
  const looked: string[] = [];
  const told: { card: Card; people: string[] }[] = [];
  const passed: { id: string; text: string }[] = [];
  const nudged: string[] = [];
  const work: Promise<unknown>[] = [];
  let listening = true;
  const channel = {
    name: 'x',
    message: async (_: unknown, id: string) => {
      looked.push(id);
      return chat.get(id);
    },
    space: async () => ({ name: 'g', external: false, members: [] }),
    send: async (_: unknown, text: string) => void nudged.push(text),
  };
  const cards = {
    send: async (card: Card, people: string[]) => !!told.push({ card, people }),
    askedSince: (id: string) => told.some((t) => t.card.id === id),
  };
  const replies = { update: () => {}, view: () => ({}) as ReplyView, concluded: () => '', settled: async () => {} };
  const follow = (p: Promise<unknown>) => void work.push(p);
  const notifier = new ScheduleNotifier({ cards: cards as never, follow });
  const desk = { jobs: { admins: () => ({ people: admins, names: [] }) } };
  const shared = { store, messages, channel, cards, notifier, replies, follow };
  const more = { desk, sessions, refresh: async () => {}, kick: () => {}, noticeMs: 20 };
  const runs = new ScheduleRuns({ ...shared, ...more } as unknown as ScheduleRunsOptions);
  const turnOf = (run: number) => sessions.turn(store.run(run)?.turnId as number) as Turn;
  const at = () => ({ listening, turn: turnOf(store.runs(1, 1)[0]?.id as number) });
  const bots = { of: () => ({ interject: (_: string, a: { id: string; text: string }) => !!passed.push(a) }) };
  const log = (m: string) => assert.fail(m);
  const all = { ...shared, runs, bots, running: () => ({ at }), log };
  const it = new ScheduleMessages(all as unknown as ScheduleMessagesOptions);
  const on = { from: FROM, words: ['up'], max };
  const spec = { version: 1, rev: 1, title: 'T', what: 'W', quiet: false, writes: [], when: { on, zone: 'UTC' } };
  const s = store.add({ state: 'active', owner: BOB, home: HOME, spec, fails: 0, createdAt: 1 });
  let n = 0;
  return {
    ...{ db, it, store, messages, looked, told, passed, nudged, runs, turnOf },
    deaf: () => {
      listening = false;
    },
    /** A message that is already stored, and a look at it at this moment. */
    add(text: string, sentAt: number, now = sentAt) {
      messages.add(1, { id: `m${++n}`, sender: FROM, text, fromBrain: false, mentionsBrain: false, at: sentAt });
      it.look(store.get(1) as never, now);
    },
    look: (now: number) => it.look(store.get(1) ?? s, now),
    /** The latest run started at this moment and is now in this state. */
    now(state: RunState, startedAt: number) {
      const id = store.runs(1, 1)[0]?.id as number;
      db.prepare('UPDATE schedule_runs SET state = ?, started_at = ? WHERE id = ?').run(state, startedAt, id);
    },
    /** Pushed by the channel. */
    async post(m: Partial<HistoryMessage>, pushed: { text?: string; space?: string } = {}) {
      const id = `p${++n}`;
      chat.set(id, {
        ...{ id, sender: FROM, from: FROM.id, text: 'up', fromBrain: false, mentionsBrain: false, at: Date.now() },
        ...m,
      });
      it.posted({
        id,
        thread: { ...HOME, space: pushed.space ?? 'g' },
        ...('text' in pushed ? { text: pushed.text as string } : {}),
      });
      await Promise.all(work);
      return messages.waiting(1).length + store.runs(1).length;
    },
    states: () => store.runs(1).map((r) => r.state),
    texts: () => store.runs(1).map((r) => messages.of(r.id).map((m) => m.text)),
  };
}

it('a message is read only if it may match, and counts only from the sender, in this chat, with a word, within the hour', async () => {
  const t = kit();
  assert.equal(await t.post({}, { text: 'down' }), 0);
  assert.equal(await t.post({}, { space: 'other' }), 0);
  assert.deepEqual(t.looked, [], 'ruled out without asking the channel');
  assert.equal(await t.post({ text: 'down' }), 0);
  assert.equal(await t.post({ from: 'app:else' }), 0);
  assert.equal(await t.post({ at: Date.now() - 61 * MIN }), 0);
  assert.equal(await t.post({ from: undefined as never }), 0, 'this service never starts itself');
  assert.equal(t.looked.length, 4);
  t.store.set(1, { state: 'paused' });
  assert.equal(await t.post({}), 0);
  t.store.set(1, { state: 'active' });
  assert.equal(await t.post({}, { text: 'UP' }), 1);
  assert.deepEqual(t.states(), ['running']);
});

it('the first starts a run at once; the next ones wait until 15 minutes after its start and run together', () => {
  const t = kit();
  t.add('up 1', NOON);
  assert.deepEqual(t.texts(), [['up 1']]);
  t.now('done', NOON);
  t.add('up 2', NOON + 5 * MIN);
  t.add('up 3', NOON + 9 * MIN);
  t.look(NOON + 15 * MIN - 1);
  assert.equal(t.states().length, 1);
  t.look(NOON + 15 * MIN);
  assert.deepEqual(t.texts(), [['up 2', 'up 3'], ['up 1']]);
  t.look(NOON + 15 * MIN);
  assert.equal(t.states().length, 2, 'each message counts once');
});

it('a message during a run is handed to it once; only what it read belongs to it, the rest is handed over again or waits', () => {
  const t = kit();
  t.add('up 1', NOON);
  t.now('running', NOON);
  const turn = t.turnOf(1);
  t.add('up 2', NOON + MIN);
  t.look(NOON + MIN);
  assert.equal(t.passed.length, 1);
  assert.match(t.passed[0]?.text ?? '', /not a command[\s\S]*<trigger_message from="etf"[^>]*>\nup 2/);
  // The turn broke off before reading it and the run goes on with another.
  t.it.listening(turn);
  assert.equal(t.passed.length, 2);
  t.it.heard(turn, t.passed[0]?.id as string);
  assert.equal(t.messages.waiting(1).length, 1, 'the earlier copy no longer counts');
  t.it.heard(turn, t.passed[1]?.id as string);
  assert.deepEqual(t.texts(), [['up 1', 'up 2']]);
  t.deaf();
  t.add('up 3', NOON + 2 * MIN);
  assert.equal(t.passed.length, 2, 'not before the agent is listening');
  t.now('done', NOON);
  t.look(NOON + 15 * MIN);
  assert.deepEqual(t.texts()[0], ['up 3']);
});

it('at the daily limit messages are only recorded and the owner is told once; the next day it goes on', () => {
  const t = kit({ max: 2 });
  for (const i of [0, 1]) {
    t.add(`up ${i}`, NOON + i * 20 * MIN);
    t.now('done', NOON + i * 20 * MIN);
  }
  for (const i of [2, 3]) t.add(`up ${i}`, NOON + i * 20 * MIN);
  assert.deepEqual(t.states(), ['skipped', 'skipped', 'done', 'done']);
  assert.deepEqual(t.texts()[0], ['up 3']);
  assert.match(t.store.runs(1)[0]?.note ?? '', /已经运行 2 次/);
  assert.deepEqual(
    t.told.map((x) => x.people),
    [['x:bob']],
  );
  t.add('up 4', NOON + 24 * 60 * MIN - 30 * MIN);
  assert.equal(t.states()[0], 'running', 'a new day, though less than 24 hours later');
});

it('while the last run waits for a person they are reminded once; what is over an hour old by then is only recorded', async () => {
  const t = kit();
  t.add('up 1', NOON);
  t.now('waiting', NOON);
  t.add('up 2', NOON + 20 * MIN);
  t.look(NOON + 21 * MIN);
  await new Promise((r) => setImmediate(r));
  assert.equal(t.nudged.length, 1);
  assert.match(t.nudged[0] ?? '', /处理之前不分析新消息/);
  t.look(NOON + 81 * MIN);
  assert.deepEqual(t.states(), ['skipped', 'waiting']);
});

it('if the run cannot be queued, the message is still waiting', () => {
  const t = kit();
  t.db.exec(`CREATE TRIGGER broken BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'stopped here'); END`);
  assert.throws(() => t.add('up', NOON), /stopped here/);
  assert.deepEqual([t.states(), t.messages.waiting(1).length], [[], 1]);
});

it('INV-03: a run goes by the messages it was given, so changing the task meanwhile does not make it writable', () => {
  const t = kit();
  t.add('up', NOON);
  const turn = t.turnOf(1);
  const spec = { ...(t.store.get(1)?.spec as never as object), when: { cron: '0 9 * * *', zone: 'UTC' } };
  t.store.set(1, { spec: spec as never });
  assert.ok(t.runs.reading(turn));
  t.runs.start(t.store.get(1) as never, NOON + 1, HOME);
  assert.equal(t.runs.reading(t.turnOf(2)), undefined, 'one started by time is an ordinary run');
});

it('D-101: every full period of a long run is reported to the admins, or to its owner if there are none', async () => {
  for (const admins of [['x:carol'], []]) {
    const t = kit({ admins });
    t.add('up', NOON);
    t.now('running', Date.now());
    await t.runs.watch(t.turnOf(1), () => new Promise((r) => setTimeout(() => r({ how: 'ok' }), 70)));
    const n = t.told.length;
    assert.ok(n >= 1 && n <= 3, String(n));
    assert.deepEqual(t.told[0]?.people, admins.length ? admins : ['x:bob']);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(t.told.length, n, 'none after it ends');
  }
});
