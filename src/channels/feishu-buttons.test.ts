// D-131: what a button is for decides its look and place in the row, and all have one size, on every Feishu card.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Card, CardButton } from '../contracts/index.ts';
import { renderCard } from './feishu-card-format.ts';

const PR = { label: 'View PR', url: 'https://example.com/pull/1' };
const retry: CardButton = { label: 'Retry', value: 'retry', style: 'primary' };
const stop: CardButton = { label: 'Stop', value: 'stop' };
const seen: CardButton = { label: 'Got it', value: 'seen', style: 'quiet' };
const undo: CardButton = { label: 'Undo', value: 'undo', style: 'danger', confirm: 'Sure?' };

/** Every button drawn on the card, as "label type size". */
function drawn(card: Partial<Card>): string[] {
  const place = { thread: 't', appLink: 'https://example.com', end: () => -1, stream: false };
  const whole: Card = { id: 'c', tone: 'done', title: 'T', lines: [], panels: [], buttons: [], ...card };
  const found: string[] = [];
  JSON.stringify(renderCard(whole, place), (_k, v) => {
    if (v?.tag === 'button') found.push(`${v.text.content} ${v.type} ${v.size}`);
    return v;
  });
  return found;
}

it('the next step comes first and housekeeping last, all in one size', () => {
  assert.deepEqual(drawn({ buttons: [seen, stop, undo, retry] }), [
    'Retry primary small',
    'Stop default small',
    'Undo danger small',
    'Got it default small',
  ]);
});

it('a link is the next step only when no button is', () => {
  assert.deepEqual(drawn({ link: PR, buttons: [seen] }), ['View PR primary small', 'Got it default small']);
  assert.deepEqual(drawn({ link: PR, buttons: [retry] }), ['Retry primary small', 'View PR default small']);
});

it('going to the thread is housekeeping, also when it is the only button', () => {
  const about = { channel: 'feishu', space: 's', thread: 'x' };
  assert.deepEqual(drawn({ about, buttons: [stop] }), ['Stop default small', '查看话题 default small']);
  assert.deepEqual(drawn({ about }), ['查看话题 default small']);
});

it('while a question is open, a link is not the next step', () => {
  const box = { name: 'q0', hint: 'Other', submit: 'submit' };
  const a: CardButton = { label: 'A', value: 'pick:0:0' };
  assert.deepEqual(drawn({ link: PR, buttons: [a], box }), ['A default small', 'View PR default small']);
});

it('buttons inside a panel look the same', () => {
  const panels = [{ title: 'P', lines: [], buttons: [stop, undo] }];
  assert.deepEqual(drawn({ panels }), ['Stop default small', 'Undo danger small']);
});
