// The checks of the design principles find what they are there for (D-124). Without this, a check that never fails
// would look like a principle that always holds. Samples of personal data are put together here, so that this file
// does not contain any itself.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  beyond,
  designProblems,
  historyIn,
  mergesRequests,
  namesPlatform,
  personalData,
  shrinksDatabase,
  translatedDesignProblems,
} from '../../scripts/governance/principles.ts';
import { withoutComments } from '../../scripts/governance/source.ts';

const known = {
  decisions: [['D-01'], ['D-08b', 'D-31']],
  invariants: ['INV-01'],
  hasFile: (p: string) => p === 'src/a.test.ts',
};
const principle = (n: string, from: string, by: string) =>
  `### P-${n} A principle\n\nWhy.\n\n**依据**：${from}\n**保证**：${by}\n\n`;
const design = (...parts: string[]) => designProblems(`# Principles\n\n${parts.join('')}`, known);

describe('the document of principles', () => {
  it('has an English version that names the same decisions and guarantees, in any wording', () => {
    const zh = principle('01', 'D-01、D-31', 'INV-01、`src/a.test.ts`');
    const en = zh.replace('依据', 'Decisions').replace('保证', 'Guaranteed by').replaceAll('、', ', ');
    assert.deepEqual(translatedDesignProblems(zh, en), []);
    for (const lost of ['D-31', 'INV-01', '`src/a.test.ts`'])
      assert.match(translatedDesignProblems(zh, en.replace(lost, ''))[0] ?? '', /^part 1 names something else/);
    assert.equal(translatedDesignProblems(zh + principle('02', 'D-01', '评审'), en).length, 1);
  });

  it('passes when every principle names what exists and every decision has one, also by a merged number', () => {
    const good = [principle('01', 'D-01', 'INV-01、`src/a.test.ts`'), principle('02', 'D-31', '评审')];
    assert.deepEqual(design(...good), []);
  });

  const other = principle('02', 'D-08b', '评审');
  for (const [what, parts, expected] of [
    ['a decision that belongs to no principle', [principle('01', 'D-01', '评审')], /^D-08b belongs to no principle/],
    ['a decision that does not exist', [principle('01', 'D-01、D-99', '评审'), other], /^P-01: D-99 does not exist/],
    ['no decision', [principle('01', 'D-01、D-08b', '评审'), principle('02', '—', '评审')], /^P-02: 依据 names no/],
    ['no guarantee', [principle('01', 'D-01、D-08b', '').replace('**保证**：', '')], /^P-01: 保证 is empty/],
    ['an invariant that does not exist', [principle('01', 'D-01', `INV-${99}`), other], /^P-01: 保证 names INV-9/],
    ['a test that was deleted', [principle('01', 'D-01', '`src/b.test.ts`'), other], /^P-01: 保证 names `src\/b/],
    ['a guarantee in plain words', [principle('01', 'D-01', '大家自觉'), other], /^P-01: 保证 names 大家自觉/],
    ['a gap in the numbers', [principle('01', 'D-01', '评审'), principle('03', 'D-08b', '评审')], /numbered P-02/],
  ] as [string, string[], RegExp][])
    it(`finds ${what}`, () => {
      const found = design(...parts);
      assert.equal(found.length, 1, found.join('\n'));
      assert.match(found[0] ?? '', expected);
    });

  it('finds a document whose principles cannot be recognized', () => {
    assert.match(design('## P-01 wrong level\n')[0] ?? '', /no principles found/);
  });
});

it('documents: dates and issue numbers are found; ranges, versions and examples of numbers are not', () => {
  for (const bad of ['维护者 12-25 定', '2026-12-28 实测', '（#135）', '见 #42'])
    assert.equal(historyIn(`一\n${bad}`).length, 1, bad);
  assert.match(historyIn('一\n二 12-25')[0] ?? '', /^2: a date/);
  for (const good of ['D-08b、D-12', 'INV-01', '10-35 秒', 'Ubuntu 24.04', '任务 #1', '`&#8203;`', '192-168-12-25-1'])
    assert.deepEqual(historyIn(good), [], good);
});

it('database: removing or renaming is found, adding is not, comments do not count (D-76)', () => {
  for (const bad of [
    "db.exec('DROP TABLE a')",
    "db.exec('drop table if exists a')",
    'ALTER TABLE a DROP COLUMN b',
    'ALTER TABLE a DROP b',
    'ALTER TABLE a RENAME TO b',
    'ALTER TABLE a RENAME COLUMN b TO c',
  ])
    assert.equal(shrinksDatabase(bad).length, 1, bad);
  for (const good of ['ALTER TABLE a ADD COLUMN b TEXT', 'CREATE TABLE a (b)', 'DROP INDEX a', 'DELETE FROM a'])
    assert.deepEqual(shrinksDatabase(good), [], good);
  assert.deepEqual(shrinksDatabase(withoutComments('// DROP TABLE a\nconst a = 1;')), []);
});

it('core: the name of a chat app or a platform is found, whatever its case; slack in the sense of room is not', () => {
  for (const bad of ["if (channel === 'feishu')", 'gitlabHost', "from './GitHub.ts'", "'Slack'", 'larkClient'])
    assert.equal(namesPlatform(bad).length, 1, bad);
  assert.deepEqual(namesPlatform('const SLACK_MS = 5; forge.merge()'), []);
});

it('merging: the address of a merge is found, those of merge requests are not (D-110)', () => {
  assert.equal(mergesRequests('post(`/repos/a/pulls/1/merge`)').length, 1);
  assert.deepEqual(mergesRequests("get('/projects/1/merge_requests/2/notes')"), []);
});

describe('personal data (D-124)', () => {
  const hex = '0123456789abcdef0123456789abcdef';
  const mixed = 'aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4';
  const samples: [string, string][] = [
    ['an address at a personal provider', `someone.real${'@'}gmail.com`],
    ['a home directory', `/home/${'somebody'}/work`],
    ['a home directory on a Mac', `/Users/${'somebody'}/work`],
    ['a link to a session', `https://claude.ai/code/${'session_'}01AbCdEfGh`],
    ['a Feishu user', `o${'n_'}${hex}`],
    ['a Feishu chat', `o${'c_'}${hex}`],
    ['a GitHub token', `gh${'p_'}${mixed}`],
    ['a model key', `sk-${'ant-'}api03-${mixed}${mixed}`],
    ['an AWS key', `AK${'IA'}QWERTYUIOPASDFGH`],
    ['a private key', `-----BEGIN ${'PRIVATE'} KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQ'.repeat(3).slice(0, 64)}`],
  ];
  for (const [what, text] of samples)
    it(`finds ${what} and does not repeat it`, () => {
      const found = personalData(`first line\n${text}`);
      assert.equal(found.length, 1);
      assert.match(found[0] ?? '', /^[23]: /);
      assert.ok(!text.split('\n').some((l) => found[0]?.includes(l)));
    });

  it('leaves made-up values alone', () => {
    for (const good of [
      'me@example.com',
      '/home/team-harness/data',
      '/home/<user>/work',
      `gh${'p_'}${'x'.repeat(36)}`,
      `o${'n_'}${'0'.repeat(32)}`,
      `AK${'IA'}IOSFODNN7EXAMPLE`,
      'x'.repeat(64),
    ])
      assert.deepEqual(personalData(good), [], good);
  });
});

it('exceptions: exactly the registered number of lines passes; one more, or one that is gone, does not', () => {
  const allowed: Record<string, [number, string]> = { 'src/a.ts': [1, 'a reason'] };
  assert.deepEqual(beyond('src/a.ts', ['3: x'], allowed), []);
  assert.deepEqual(beyond('src/b.ts', [], allowed), []);
  assert.match(beyond('src/a.ts', ['3: x', '9: x'], allowed)[0] ?? '', /2 such lines instead of the 1 .*a reason/);
  assert.match(beyond('src/a.ts', [], allowed)[0] ?? '', /0 such lines/);
  assert.equal(beyond('src/b.ts', ['1: x'], allowed)[0], 'src/b.ts:1: x');
});
