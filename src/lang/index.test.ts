// The Chinese interface comes from the tables, the English one from the code (D-123).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { tableProblems, textsIn } from '../../scripts/governance/lang.ts';
import { outdated, stamp } from '../../scripts/governance/translated.ts';
import { plural, tr } from './index.ts';

/** A hole in the source of a template string. */
const hole = (code: string) => `\${${code}}`;

/** Runs code that sees `tr` and `plural` with the English interface, and returns what it prints. */
function inEnglish(code: string): string {
  const lang = JSON.stringify(new URL('./index.ts', import.meta.url).href);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { plural, tr } from ${lang}; ${code}`], {
    encoding: 'utf8',
    env: { ...process.env, TEAM_HARNESS_LANGUAGE: 'en' },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trimEnd();
}

it('Chinese by default: holes follow the translation, and what fills them is left alone', () => {
  assert.equal(tr`Waiting for ${'{1}'} to enable ${'$& bot'} in this group`, '$& bot在该群组中尚未启用，等待{1}处理');
  assert.equal(tr`${1} ${plural(1, 'note')} not recorded`, '1 条笔记未收录');
});

it('text without a translation is shown in English', () => {
  assert.equal(tr`No such text ${1}`, 'No such text 1');
  assert.equal(tr`toString`, 'toString');
});

it('English when asked for, with the right plural', () => {
  assert.equal(
    inEnglish(`for (const n of [1, 2]) console.log(tr\`${hole('n')} ${hole('plural(n, "note")')} not recorded\`)`),
    '1 note not recorded\n2 notes not recorded',
  );
});

it('finds texts inside other texts, with escapes resolved; plural is optional in Chinese', () => {
  const inner = hole(`x ? tr\`\\n(${hole('y')})\` : z`);
  const source = `const a = tr\`it\\'s ${hole('n')} ${hole("plural(n, 'day')")}${inner}\`; // tr\`not this\``;
  assert.deepEqual(textsIn(source), [
    { key: "it's {0} {1}{2}", needed: [0, 2] },
    { key: '\n({0})', needed: [0] },
  ]);
});

it('the check reports text without Chinese, lost and invented holes, and leftovers', () => {
  const texts = [
    { key: 'a {0} {1}', needed: [0] },
    { key: 'b', needed: [] },
  ];
  assert.deepEqual(tableProblems(texts, { 'a {0} {1}': '甲 {0}', b: '乙' }), []);
  assert.match(tableProblems(texts, { b: '乙' }).join(), /has no Chinese for "a \{0\} \{1\}"/);
  assert.match(tableProblems(texts, { 'a {0} {1}': '甲', b: '乙' }).join(), /leaves out \{0\}/);
  assert.match(tableProblems(texts, { 'a {0} {1}': '甲 {0} {2}', b: '乙' }).join(), /uses \{2\}, which does not exist/);
  assert.match(tableProblems(texts, { 'a {0} {1}': '甲 {0}', b: '乙', c: '丙' }).join(), /no longer uses: "c"/);
});

it('the check notices when only the Chinese version of a document changed, or a section is missing', () => {
  const [zh, en] = ['docs/guides/x.md', 'docs/guides/x.en.md'];
  const english = '# X\n\n## Use\n\n<!-- English version of docs/guides/x.md at 1b4f0e985197 -->\n';
  const said = (chinese: string, text?: string) => outdated(zh, chinese, en, text) ?? '';
  const stamped = stamp(zh, '# 甲\n\n## 使用\n', english);
  assert.equal(said('# 甲\n\n## 使用\n', stamped), '');
  assert.equal(stamp(zh, '# 甲\n\n## 使用\n', stamped), stamped);
  assert.match(said('# 甲\n\n## 用法\n', stamped), /changed after .*x\.en\.md was last checked/);
  assert.match(said('# 甲\n\n## 使用\n\n## 限制\n', stamped), /same sections/);
  assert.match(said('# 甲\n'), /no English version/);
});
