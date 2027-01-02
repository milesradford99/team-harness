// D-135: whose messages start a task. If this is wrong, the requester confirms a task that listens to someone else.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { HistoryMessage } from '../contracts/index.ts';
import { sourceOf } from './schedule-source.ts';

const said = (from: string | undefined, text: string, more: Partial<HistoryMessage> = {}): HistoryMessage => ({
  ...{ id: text, sender: { name: from ?? 'Team Harness' }, text, fromBrain: !from, mentionsBrain: false },
  ...(from ? { from: `app:${from}` } : {}),
  ...more,
});
const PAGE = [
  said('etf', 'A up 1'),
  said('etf', 'A up 2\nbody'),
  said(undefined, 'A up, by this service'),
  said('amy', 'A up, please look', { mentionsBrain: true }),
  said('ci', 'build failed'),
  said('etf', 'A UP 3'),
  said('etf', 'A up 4'),
];
const chat = { space: 'g', thread: '' };
const from = (name: string) => ({ id: `app:${name}`, name });

function ask(
  words: string | undefined,
  o: Partial<{ daily: number; quoted: HistoryMessage; old: string; page: HistoryMessage[] }> = {},
) {
  const channel = { earlier: async () => ({ messages: o.page ?? PAGE, next: undefined }) };
  const old = o.old ? { from: from(o.old), words: ['old'], max: 7 } : undefined;
  return sourceOf(channel, chat, { words, daily: o.daily }, o.quoted, old);
}

it('the sender is the only one who wrote the words lately; commands and this service do not count; the newest 3 are shown', async () => {
  assert.deepEqual(await ask(' up \n\nup\ndown'), {
    trigger: { from: from('etf'), words: ['up', 'down'], max: 20 },
    samples: ['A up 4', 'A UP 3', 'A up 2'],
  });
  await assert.rejects(ask('nothing'), /sender is unknown\. Ask the user to quote/);
  await assert.rejects(ask('up\nbuild'), /Several people or bots wrote these words: etf, ci\./);
});

it('a quoted message decides, but it must have one of the words; quoting a card of this bot changes nothing', async () => {
  assert.deepEqual((await ask('up\nbuild', { quoted: said('ci', 'build failed') })).trigger.from, from('ci'));
  await assert.rejects(ask('up', { quoted: said('ci', 'build failed') }), /quoted message has none of the words/);
  const { trigger } = await ask('up', { quoted: said(undefined, 'Confirm the scheduled task'), old: 'ci' });
  assert.deepEqual(trigger, { from: from('ci'), words: ['up'], max: 7 });
});

it('a change keeps what was not mentioned; the number of runs has to make sense', async () => {
  assert.deepEqual((await ask(undefined, { old: 'ci', daily: 3 })).trigger, {
    from: from('ci'),
    words: ['old'],
    max: 3,
  });
  assert.equal((await ask('up', { daily: 96 })).trigger.max, 96);
  for (const daily of [0, 97, 1.5]) await assert.rejects(ask('up', { daily }), /from 1 to 96/);
  await assert.rejects(ask(undefined), /words is missing/);
  await assert.rejects(ask(' \n '), /words is missing/);
});

it('without access to the history, a quoted message is enough; otherwise it says why', async () => {
  const channel = { earlier: () => Promise.reject(new Error('no access')) };
  const go = (quoted?: HistoryMessage) => sourceOf(channel, chat, { words: 'up', daily: undefined }, quoted, undefined);
  assert.deepEqual(await go(PAGE[0]), { trigger: { from: from('etf'), words: ['up'], max: 20 }, samples: [] });
  await assert.rejects(go(), /no access\. Ask the user to quote/);
});
