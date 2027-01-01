// D-132: which choices count as an answer. What a channel or the page sends is not trusted, so anything missing or
// made up is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answersOf, askingHead } from './questions.ts';

const options = (...labels: string[]) => labels.map((label) => ({ label }));
const one = { question: '哪边？', options: options('前端', '后端') };
const many = { question: '补什么？', options: options('测试', '文档', '示例'), multiSelect: true };

test('a form counts only if every question has choices that exist, one unless several are allowed', () => {
  const of = (picked?: Record<string, string[]>) =>
    answersOf({ questions: [one, many] }, { button: 'submit', ...(picked && { picked }) });
  assert.deepEqual(of({ q0: ['1'], q1: ['2', '0'] }), ['后端', '测试、示例'], 'in the order of the options');
  const wrong: (Record<string, string[]> | undefined)[] = [
    undefined,
    { q0: ['1'] },
    { q0: ['1'], q1: [] },
    { q0: ['0', '1'], q1: ['0'] },
    { q0: ['2'], q1: ['0'] },
    { q0: ['1'], q1: ['0', 'x'] },
    { q0: ['后端'], q1: ['0'] },
  ];
  for (const bad of wrong) assert.equal(of(bad), undefined, JSON.stringify(bad));
});

test('a button answers a single question only', () => {
  assert.deepEqual(answersOf({ questions: [one] }, { button: 'pick:0:1' }), ['后端']);
  assert.equal(answersOf({ questions: [one] }, { button: 'pick:0:2' }), undefined);
  assert.equal(answersOf({ questions: [one, one] }, { button: 'pick:0:1' }), undefined);
});

test('a question without options can only be answered in words, and then none of them has a form', () => {
  const head = askingHead({ questions: [one, { question: '叫什么名字？', options: [] }] }, true);
  assert.deepEqual([head.form, head.buttons], [undefined, []]);
  assert.match(head.lines.join('\n'), /哪边？\n· 前端\n· 后端\n叫什么名字？\n请 @ 机器人/);
});
