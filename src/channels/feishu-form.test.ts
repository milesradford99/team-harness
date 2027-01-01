// D-132: the form and the single text box are what Feishu accepts, and their callbacks are read back as what was chosen
// and typed. Rules from Feishu's "Form container" and "Input" documentation: a form is directly in the body, every
// element in it is named and different, and it has one submit button; an input outside a form sends by itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '../contracts/index.ts';
import { renderCard } from './feishu-card-format.ts';
import { filledIn } from './feishu-form.ts';

interface Element {
  tag: string;
  name?: string;
  required?: boolean;
  form_action_type?: string;
  elements?: Element[];
  behaviors?: { value: object }[];
}
const base: Card = {
  ...{ id: 'reply:1', tone: 'waiting', title: '需要确认 3 个问题', answer: '找到了' },
  ...{ lines: [], panels: [], buttons: [] },
};
const card: Card = {
  ...base,
  form: {
    fields: [
      { name: 'q0', label: '哪边？', options: [{ label: '前端', value: '0', description: '只改页面' }], hint: '其他' },
      { name: 'q1', label: '补什么？', options: [{ label: '测试', value: '0' }], many: true, hint: '其他' },
      { name: 'q2', label: '叫什么？', options: [], hint: '填写' },
    ],
    more: { name: 'more', label: '其他补充', hint: '选填' },
    submit: { label: '提交', value: 'submit', style: 'primary' },
  },
};
const place = { thread: 't', appLink: 'https://x', end: () => 0, stream: false };
const elementsOf = (c: Card) => (renderCard(c, place).body as { elements: Element[] }).elements;

test('the form is directly in the body below the answer; every question has a text box, which alone is enough; the one below them can stay empty', () => {
  const all = elementsOf(card);
  const at = all.findIndex((e) => e.tag === 'form');
  assert.ok(at > all.findIndex((e) => e.tag === 'markdown'));
  const named = all[at]?.elements?.filter((e) => e.name) ?? [];
  assert.deepEqual(
    named.map((e) => [e.tag, e.name, e.required]),
    [
      ['select_static', 'q0', false],
      ['input', 'q0_typed', false],
      ['multi_select_static', 'q1', false],
      ['input', 'q1_typed', false],
      ['input', 'q2_typed', true],
      ['input', 'more_typed', false],
      ['button', 'submit', undefined],
    ],
  );
  const submit = named.at(-1);
  assert.equal(submit?.form_action_type, 'submit');
  assert.match(JSON.stringify(submit), /"th_card":"reply:1","th_button":"submit","th_thread":"t"/);
  assert.match(JSON.stringify(all[at]), /前端：只改页面/);
});

test('a single text box is outside any form and says which card and question it answers', () => {
  const box = elementsOf({ ...base, box: { name: 'q0', hint: '其他', submit: 'submit' } }).find(
    (e) => e.tag === 'input',
  );
  const value = box?.behaviors?.[0]?.value;
  assert.deepEqual(value, { th_card: 'reply:1', th_button: 'submit', th_thread: 't', th_field: 'q0' });
  assert.deepEqual(filledIn({ value: value as object, input_value: '都不要' }), { typed: { q0: '都不要' } });
});

test('one choice comes back as a string, several as a list, words apart from them; what is empty or odd is left out', () => {
  const form_value = { q0: '1', q0_typed: '', q1: ['0', '2'], q1_typed: '还有日志', q2: null, q3: { a: 1 }, q4: '' };
  assert.deepEqual(filledIn({ form_value }), {
    picked: { q0: ['1'], q1: ['0', '2'], q2: [], q3: [], q4: [] },
    typed: { q1: '还有日志' },
  });
  assert.deepEqual(filledIn({}), {});
});
