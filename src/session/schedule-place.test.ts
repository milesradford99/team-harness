// Unit tests for where a scheduled task runs, notice card numbers and the state machine of requests.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { noticeCard } from './schedule-notify.ts';
import { isPrivateDest, scheduleBot, scheduleDest, scheduleGroup } from './schedule-place.ts';
import { type Schedule, ScheduleStore } from './schedule-store.ts';

const base = (over: Partial<Schedule> = {}): Schedule => ({
  id: 1,
  state: 'active',
  owner: { channel: 'feishu', id: 'on_pm', name: 'pm-bob' },
  home: { space: 'p2p_ou_pm', thread: '', private: true },
  fails: 0,
  createdAt: 1,
  ...over,
});

describe('schedule-place decides the place and the bot', () => {
  it('an old record without runBot uses home.bot; an explicit runBot=null means the first bot', () => {
    assert.equal(scheduleBot(base({ home: { space: 'oc_1', thread: '', bot: 'b2' } })), 'b2');
    assert.equal(scheduleBot(base({ home: { space: 'oc_1', thread: '', bot: 'b2' }, runBot: null })), undefined);
    assert.equal(scheduleBot(base({ runBot: 'b2' })), 'b2');
  });

  it('a private chat task moved to a public group goes to the group, not the private chat, and still does after changing bots', () => {
    const s = base({ movedTo: 'oc_hall', runBot: 'b2' });
    assert.equal(isPrivateDest(s), false);
    assert.deepEqual(scheduleDest(s), { space: 'oc_hall', thread: '', bot: 'b2' });
    assert.equal(
      scheduleGroup(s, (t) => `feishu:${t.space}`),
      'feishu:oc_hall',
    );
  });

  it('a private chat task that was not moved uses the new private chat after changing bots', () => {
    const s = base({ runBot: 'b2', dm: { space: 'p2p_b2', thread: '', private: true, bot: 'b2' } });
    assert.equal(isPrivateDest(s), true);
    assert.deepEqual(scheduleDest(s), { space: 'p2p_b2', thread: '', private: true, bot: 'b2' });
  });
});

describe('notice card numbers and the state machine of requests', () => {
  it('different event types and sequence numbers never share a card number', () => {
    const a = noticeCard(1, 'model', 1);
    const b = noticeCard(1, 'run', 1);
    const c = noticeCard(1, 'pause', 2);
    assert.equal(new Set([a, b, c]).size, 3);
    assert.ok([a, b, c].every((id) => !id.startsWith('note:')));
  });

  it('request states: pending -> waiting -> cancelling; failed -> retry -> pending', () => {
    const db = new DatabaseSync(':memory:');
    const store = new ScheduleStore(db);
    store.wish(1, 'move', '管理员', { target: 'oc_hall', allowEnable: true });
    assert.equal(store.wishes()[0]?.state, 'pending');
    store.hold(1, 'move', '等待同意', true);
    assert.equal(store.wishes()[0]?.state, 'waiting');
    store.cancel(1, 'move');
    assert.equal(store.wishes()[0]?.state, 'cancelling');
    store.granted(1, 'move');
    assert.equal(store.wishes().length, 0);

    store.wish(1, 'bot', '管理员', { bot: 'b2' });
    store.hold(1, 'bot', '等待私聊', true);
    assert.equal(store.updateFor(1, 'bot', { model: { name: 'm2' } }), true);
    assert.deepEqual(
      [store.wishes()[0]?.state, store.wishes()[0]?.asked, store.wishes()[0]?.model?.name],
      ['waiting', true, 'm2'],
    );
    store.cancel(1, 'bot');
    assert.equal(store.wishes()[0]?.state, 'cancelling');
    assert.equal(
      store.updateFor(1, 'bot', { model: { name: 'm3' } }),
      false,
      'a model update cannot revive a withdrawn request',
    );
    assert.equal(store.wishes()[0]?.state, 'cancelling');
    store.granted(1, 'bot');

    store.wish(1, 'bot', '管理员', { bot: 'b2' });
    store.hold(1, 'bot', '群主未审批', false);
    assert.equal(store.wishes()[0]?.state, 'failed');
    store.retry(1, 'bot');
    assert.deepEqual([store.wishes()[0]?.state, store.wishes()[0]?.trouble], ['pending', undefined]);
    store.cancel(1, 'bot');
    assert.equal(store.wishes().length, 0);
  });
});
