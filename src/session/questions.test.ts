// D-132: what counts as an answer. What a channel or the page sends is not trusted, so anything missing or made up is
// refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Question } from '../contracts/index.ts';
import { type Answer, answerLine, answerPrompt, answersOf, askingHead, moreOf } from './questions.ts';

const options = (...labels: string[]) => labels.map((label) => ({ label }));
const one = { question: '哪边？', options: options('前端', '后端') };
const many = { question: '补什么？', options: options('测试', '文档', '示例'), multiSelect: true };
const open = { question: '叫什么名字？', options: [] };
const chose = (...chosen: string[]): Answer => ({ chosen, words: '' });

test('a form counts only if every question has choices that exist, one unless several are allowed', () => {
  const of = (picked?: Record<string, string[]>) =>
    answersOf({ questions: [one, many] }, { button: 'submit', ...(picked && { picked }) });
  assert.deepEqual(
    of({ q0: ['1'], q1: ['2', '0'] }),
    [chose('后端'), chose('测试', '示例')],
    'in the order of the options',
  );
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

test('words answer a question alone or add to what is chosen; blank ones are none, and they do not excuse a wrong choice', () => {
  const of = (picked: Record<string, string[]>, typed: Record<string, string>) =>
    answersOf({ questions: [one, many, open] }, { button: 'submit', picked, typed });
  assert.deepEqual(of({ q0: [], q1: ['0'] }, { q0: ' 都改 ', q1: '还有日志', q2: '小明' }), [
    { chosen: [], words: '都改' },
    { chosen: ['测试'], words: '还有日志' },
    { chosen: [], words: '小明' },
  ]);
  assert.equal(of({ q0: ['0'], q1: ['0'] }, { q2: '  ' }), undefined);
  assert.equal(of({ q0: ['9'], q1: ['0'] }, { q0: '都改', q2: '小明' }), undefined);
});

test('a button answers a single question only, and so does its text box', () => {
  assert.deepEqual(answersOf({ questions: [one] }, { button: 'pick:0:1' }), [chose('后端')]);
  assert.equal(answersOf({ questions: [one] }, { button: 'pick:0:2' }), undefined);
  assert.equal(answersOf({ questions: [one, one] }, { button: 'pick:0:1' }), undefined);
  assert.deepEqual(answersOf({ questions: [one] }, { button: 'submit', typed: { q0: '都改' } }), [
    { chosen: [], words: '都改' },
  ]);
});

test('the agent can tell words from options and a note from an answer; the card shortens long ones', () => {
  const answers = [chose('后端'), { chosen: ['测试'], words: '还有日志' }, { chosen: [], words: '小明' }];
  const prompt = answerPrompt({ questions: [one, many, open] }, answers);
  assert.match(
    prompt,
    /- 哪边？ 后端\n- 补什么？ 测试 \(they added\) 还有日志\n- 叫什么名字？ \(in their own words\) 小明\n/,
  );
  assert.deepEqual(answers.map(answerLine), ['后端', '测试（「还有日志」）', '「小明」']);
  assert.equal(answerLine({ chosen: [], words: '长'.repeat(101) }), `「${'长'.repeat(100)}…」`);
});

test('what is said besides the questions reaches the agent apart from the answers, and does not stand in for one', () => {
  const click = { button: 'submit', picked: { q0: ['0'] }, typed: { more: ' 顺便改标题 ' } };
  const answers = answersOf({ questions: [one] }, click);
  assert.deepEqual(answers, [chose('前端')]);
  const prompt = answerPrompt({ questions: [one] }, answers as Answer[], moreOf(click));
  assert.match(prompt, /- 哪边？ 前端\nBesides the questions, they said: 顺便改标题\n/);
  assert.doesNotMatch(
    answerPrompt({ questions: [one] }, answers as Answer[], moreOf({ typed: { more: ' ' } })),
    /Besides/,
  );
  assert.equal(answersOf({ questions: [one, one] }, { ...click, typed: { more: '都行' } }), undefined);
});

test('nothing the agent put into its question is lost: labels, several choices, drawings, questions without options', () => {
  const drawn: Question = { ...one, header: '范围', options: [{ label: '前端', preview: '[ A ]\n[ B ]' }] };
  const { form, panels, buttons } = askingHead({ questions: [drawn, many, open] }, true);
  assert.deepEqual(
    form?.fields.map((f) => [f.label, f.options.length, !!f.many]),
    [
      ['范围：哪边？', 1, false],
      ['补什么？', 3, true],
      ['叫什么名字？', 0, false],
    ],
  );
  assert.deepEqual(panels, [{ title: '预览：前端', lines: ['[ A ]', '[ B ]'], code: true }]);
  assert.deepEqual(buttons, []);
  const alone = askingHead({ questions: [open] }, false);
  assert.deepEqual([alone.title, alone.form, alone.box?.name], ['叫什么名字？', undefined, 'q0']);
});
