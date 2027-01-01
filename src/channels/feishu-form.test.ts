// D-132: the form is what Feishu accepts, and its callback is read back as what was chosen. Rules from Feishu's "Form
// container" documentation: directly in the body, every element in it named and different, one submit button.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '../contracts/index.ts';
import { renderCard } from './feishu-card-format.ts';
import { pickedIn } from './feishu-form.ts';

interface Element {
  tag: string;
  name?: string;
  form_action_type?: string;
  elements?: Element[];
}
const card: Card = {
  ...{
    id: 'reply:1',
    tone: 'waiting',
    title: '需要确认 2 个问题',
    answer: '找到了',
    lines: [],
    panels: [],
    buttons: [],
  },
  form: {
    fields: [
      { name: 'q0', label: '哪边？', options: [{ label: '前端', value: '0', description: '只改页面' }] },
      { name: 'q1', label: '补什么？', options: [{ label: '测试', value: '0' }], many: true },
    ],
    submit: { label: '提交', value: 'submit', style: 'primary' },
  },
};
const place = { thread: 't', appLink: 'https://x', end: () => 0, stream: false };

test('the form is directly in the body below the answer, with named menus and a submit button that says which card', () => {
  const all = (renderCard(card, place).body as { elements: Element[] }).elements;
  const at = all.findIndex((e) => e.tag === 'form');
  assert.ok(at > all.findIndex((e) => e.tag === 'markdown'));
  const named = all[at]?.elements?.filter((e) => e.name) ?? [];
  assert.deepEqual(
    named.map((e) => [e.tag, e.name]),
    [
      ['select_static', 'q0'],
      ['multi_select_static', 'q1'],
      ['button', 'submit'],
    ],
  );
  assert.equal(named[2]?.form_action_type, 'submit');
  assert.match(JSON.stringify(named[2]), /"th_card":"reply:1","th_button":"submit","th_thread":"t"/);
  assert.match(JSON.stringify(all[at]), /前端：只改页面/);
});

test('one choice comes back as a string and several as a list; anything else is left out', () => {
  assert.deepEqual(pickedIn({ q0: '1', q1: ['0', '2'], q2: null, q3: { a: 1 } }), {
    picked: { q0: ['1'], q1: ['0', '2'], q2: [], q3: [] },
  });
  assert.deepEqual(pickedIn(undefined), {});
});
