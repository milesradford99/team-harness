// D-133: text on a Feishu card has two sizes, whatever state the card is in.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Card } from '../contracts/index.ts';
import { renderCard } from './feishu-card-format.ts';
import { strong } from './feishu-text.ts';

const place = { thread: 't', appLink: 'https://example.com', end: () => -1, stream: false };
const card: Card = {
  ...{ id: 'c', chat: true, tone: 'info', title: 'Stopped', answer: 'Done so far', lines: ['Read this'] },
  ...{
    panels: [{ title: 'Progress', lines: ['step'] }],
    buttons: [],
    asides: ['Stopped by Amy.', 'Resumed.'],
    note: 'Quota',
  },
};

/** Every text on the card with its size, in order. */
function sizes(c: Card): string[] {
  const found: string[] = [];
  JSON.stringify(renderCard(c, place).body, (_k, v) => {
    if (v?.tag === 'div') found.push(`${v.text.content} ${v.text.text_size ?? 'normal'}`);
    const title = v?.tag === 'collapsible_panel' && v.header.title;
    if (title) found.push(`${title.content} ${title.text_size ?? 'normal'}`);
    if (v?.tag === 'markdown') found.push(`${v.content} normal`);
    return v;
  });
  return found;
}

it('what has to be read is normal, its heading bold; steps and what the service notes are small, as one block at the end', () => {
  assert.deepEqual(sizes(card), [
    'Done so far normal',
    '**Stopped** normal',
    'Read this normal',
    'Progress notation',
    'step notation',
    'Stopped by Amy.\nResumed.\nQuota notation',
  ]);
});

it('a card that is running or stopped halfway has the same sizes', () => {
  for (const state of [{ tone: 'working' }, { frozen: true }] as const)
    assert.deepEqual(sizes({ ...card, ...state }), [
      'Stopped notation',
      'step notation',
      'Done so far normal',
      'Read this normal',
      'Stopped by Amy.\nResumed.\nQuota notation',
    ]);
});

it('a heading stays plain text: nothing in it becomes formatting or a link, and bold is closed on every line', () => {
  assert.equal(strong('Use *a*?\n\n[b](c)').content, '**Use &#42;a&#42;?**\n\n**&#91;b&#93;&#40;c&#41;**');
});

it('a drawing keeps its fixed width, cannot end its block early, and many together leave room on the card', () => {
  const draw = (lines: string[]) => ({ title: 'Preview', lines, code: true as const });
  const of = (panels: Card['panels']) => JSON.stringify(renderCard({ ...card, panels }, place));
  assert.match(of([draw(['a | b', '```', 'c'])]), /```\\na \| b\\nc\\n```/);
  const many = of(Array.from({ length: 16 }, () => draw(['画'.repeat(3000)])));
  assert.ok(Buffer.byteLength(many) < 12 * 1024, String(Buffer.byteLength(many)));
});
