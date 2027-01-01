// When a long conversation is asked about (D-130). That it applies to every way of starting a turn is in
// test/contracts/cold-talk.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { choiceFor, isCold, question, startsOver, talkOf } from './cold-talk.ts';
import type { Topic } from './store.ts';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const HOUR = 3600_000;

it('asks only when it is both longer than 200,000 tokens and idle for more than an hour', () => {
  const cold = (tokens: number, ms: number) => isCold({ tokens, at: NOW - ms }, NOW);
  assert.equal(cold(200_001, HOUR + 1), true);
  assert.equal(cold(200_000, HOUR + 1), false);
  assert.equal(cold(200_001, HOUR), false);
});

it('a choice counts only for the conversation it was made about', () => {
  const last = { tokens: 300_000, at: 5 };
  const by = { channel: 'cli', id: 'bob', name: 'bob' };
  assert.equal(choiceFor({ talk: 'keep', at: 5, by }, last), 'keep');
  assert.equal(choiceFor({ talk: 'keep', at: 4, by }, last), undefined);
  assert.equal(choiceFor(undefined, last), undefined);
  assert.equal(choiceFor({ talk: 'new', at: 5, by }, undefined), undefined);
  const topic = (talk: 'new' | 'keep') => ({ chosen: { talk, at: 5, by } }) as Topic;
  assert.equal(startsOver(topic('new'), last), true);
  assert.equal(startsOver(topic('keep'), last), false);
  assert.equal(startsOver(undefined, undefined), false);
});

it('the card says how long and how much; it recommends neither, and only mentions work that stopped halfway', () => {
  const at = (hours: number, halfway = false) => question({ tokens: 384_000, at: NOW - hours * HOUR }, halfway, NOW);
  assert.match(at(1.5).lines[0] ?? '', /停了 1 小时.*约 38 万 tokens/);
  assert.match(at(47).lines[0] ?? '', /停了 47 小时/);
  assert.match(at(49).lines[0] ?? '', /停了 2 天/);
  assert.ok(at(2, true).here?.buttons.every((b) => !b.style));
  assert.equal(at(2).lines.length, 2);
  assert.match(at(2, true).lines[2] ?? '', /上次停在一半/);
});

it('only the two buttons are choices', () => {
  assert.equal(talkOf('talk:new'), 'new');
  assert.equal(talkOf('talk:keep'), 'keep');
  assert.equal(talkOf('stop'), undefined);
});
