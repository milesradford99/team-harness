// Contract tests for the notes module and the Harness repository (D-58, D-59): real git repositories, no sessions.
// A mistake here breaks step 9 of the acceptance script: who taught it, other groups cannot see it, and a failed push
// is tried again next turn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { createHarnessRepo } from '../../src/config/index.ts';
import type { Harvested, Identity, SessionNote } from '../../src/contracts/index.ts';
import { createNoteBook } from '../../src/memory/index.ts';

const DAN: Identity = { channel: 'terminal', id: 'dev-dan', name: 'dev-dan' };
const BOB: Identity = { channel: 'terminal', id: 'pm-bob', name: 'pm-bob' };
const A = 'terminal:group-a';
const B = 'terminal:group-b';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'th-notes-'));
  dirs.push(dir);
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.invalid', ...a], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  mkdirSync(join(work, 'skills/deploy'), { recursive: true });
  mkdirSync(join(work, '.claude'));
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'AGENTS.md'), '# 规则\nRULE-ONE\n');
  writeFileSync(join(work, 'skills/deploy/SKILL.md'), '---\nname: deploy\n---\nSKILL-ONE\n');
  // Permissions and Claude Code settings written in the repository must have no effect (INV-12)
  writeFileSync(join(work, 'admins.json'), '["terminal:mallory"]');
  writeFileSync(join(work, '.claude/settings.json'), '{"hooks":{"PreToolUse":[]}}');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'init');
  git(work, 'push', '-q', remote, 'main');
  const db = new DatabaseSync(':memory:');
  const repo = createHarnessRepo({ dataDir: join(dir, 'd'), url: remote, token: () => undefined });
  const fetched = { recently: false };
  const book = createNoteBook({ db, repo, recent: () => fetched.recently });
  /** Someone goes around the brain and edits the memory branch directly. */
  const edit = (path: string, f: (old: string) => string) => {
    git(work, 'fetch', '-q', remote, 'memory');
    git(work, 'checkout', '-qf', 'FETCH_HEAD');
    let old = '';
    try {
      old = git(work, 'show', `HEAD:${path}`);
    } catch {}
    mkdirSync(join(work, path, '..'), { recursive: true });
    writeFileSync(join(work, path), f(old));
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', 'direct edit');
    git(work, 'push', '-q', remote, 'HEAD:refs/heads/memory');
  };
  const show = (path: string) => git(remote, 'show', `memory:${path}`);
  const tree = () => git(remote, 'ls-tree', '-r', '--name-only', 'memory').split('\n').filter(Boolean);
  return { dir, remote, repo, fetched, book, edit, show, tree, git };
}

type Env = ReturnType<typeof setup>;
/** The form auto memory uses by itself. */
const draft = (title: string, body: string, type = 'feedback') =>
  `---\nname: ${title}\ndescription: ${title}要点\nmetadata:\n  type: ${type}\n---\n${body}\n`;
const FOLDERS = ['personal/', 'group/', 'global/'];

/** The columns to publish, joined into one text. */
const news = (r: Harvested) => r.news.map((p) => [p.title, ...p.lines].join(' ')).join('\n');
const teach = (t: Env, o: { file?: string; text: string; by?: Identity; scope?: string; before?: SessionNote[] }) =>
  t.book.harvest({
    scope: o.scope ?? A,
    by: o.by ?? DAN,
    question: '为什么少一条？',
    before: o.before ?? [],
    files: [{ path: o.file ?? 'global/paging.md', content: o.text }],
    names: ['MEMORY.md', ...FOLDERS, o.file ?? 'global/paging.md', ...(o.before ?? []).map((n) => n.file)],
  });
const bodies = async (t: Env, scope: string) =>
  (await t.book.open(scope)).workspace.notes.map((n) => n.content).join('\n');

describe('notes and the Harness repository', () => {
  it('a new thread gets the rules and skills from the main branch, not the settings and lists in the repository (INV-12)', async () => {
    const t = setup();
    const { workspace } = await t.book.open(A);
    assert.match(workspace.agentsMd, /RULE-ONE/);
    assert.deepEqual(workspace.skills, [{ path: 'deploy/SKILL.md', content: '---\nname: deploy\n---\nSKILL-ONE\n' }]);
    assert.doesNotMatch(JSON.stringify(workspace), /mallory|PreToolUse/);
  });

  it('the brain records who taught it from the requester, and a name written by the agent does not count; other groups can use it too', async () => {
    const t = setup();
    const text = `---\nname: 分页\ndescription: 看右边界\ntype: feedback\ntaught_by: ceo\n---\nPAGING-BODY\n`;
    const r = await teach(t, { text });
    assert.match(news(r), /已记录笔记：分页 .*由 dev-dan 提供，适用范围：所有群组/);
    const [path] = t.tree();
    assert.equal(path, 'global/1-paging.md');
    assert.match(
      t.show(path as string),
      /from_group: "terminal-group-a"/,
      'also keeps which group it was noted in, for moving it between layers later',
    );
    assert.match(t.show(path as string), /taught_by: "dev-dan"/);
    assert.doesNotMatch(
      t.show(path as string),
      /为什么少一条/,
      'the original question comes with a piece of the chat, and does not go into the repository',
    );
    assert.equal(t.git(t.remote, 'log', '-1', '--format=%an|%cn', 'memory'), 'dev-dan|team-harness');
    assert.match(await bodies(t, B), /PAGING-BODY/);
    assert.match(t.book.signature([1]) ?? '', /（由 dev-dan 提供）/);
  });

  it('the agent decides what to note, and the folder decides the layer: global for everyone, group for this group, personal for this person', async () => {
    const t = setup();
    const files = [
      { path: 'MEMORY.md', content: '- [x](x.md)' },
      { path: 'global/x.md', content: draft('对账任务', 'GLOBAL-BODY', 'project') },
      { path: 'group/g.md', content: draft('群约定', 'GROUP-BODY') },
      // Classified as feedback, still personal: the folder decides
      { path: 'personal/p.md', content: draft('回答短一点', 'PERSON-BODY') },
      // Not in a folder: its own type user makes it personal, anything else global
      { path: 'u.md', content: draft('是产品', 'USER-BODY', 'user') },
      { path: 'r.md', content: draft('看板', 'REF-BODY', 'reference') },
    ];
    const names = [...files.map((f) => f.path), ...FOLDERS];
    const r = await t.book.harvest({ scope: A, by: BOB, question: 'q', before: [], files, names });
    assert.deepEqual(t.tree(), [
      'global/1-x.md',
      'global/5-r.md',
      'groups/terminal-group-a/2-g.md',
      'people/terminal-pm-bob/3-p.md',
      'people/terminal-pm-bob/4-u.md',
    ]);
    assert.match(news(r), /已记录笔记：对账任务 .*来自 pm-bob 的话题，适用范围：所有群组/);
    const [a, b] = [await bodies(t, A), await bodies(t, B)];
    assert.match(b, /metadata:\n {2}type: project\n---\n\nGLOBAL-BODY/, 'put back into a session in its own format');
    assert.match(a, /GROUP-BODY/);
    assert.doesNotMatch(b, /GROUP-BODY/);
    assert.doesNotMatch(a + b, /PERSON-BODY|USER-BODY/, 'personal ones do not go to the whole thread');
    const mine = await t.book.personal(BOB);
    assert.deepEqual(
      mine.map((n) => n.file),
      ['personal/n3-p.md', 'personal/n4-u.md'],
    );
    assert.deepEqual(await t.book.personal(DAN), []);
    const index = await t.book.index([...(await t.book.open(A)).notes, ...mine]);
    assert.match(index, /^- \[是产品\]\(personal\/n4-u\.md\)[\s\S]*\(group\/n2-g\.md\)[\s\S]*\(global\/n1-x\.md\)/);
    const again = await t.book.harvest({ scope: A, by: BOB, question: 'q', before: r.notes, files, names });
    assert.deepEqual(again.news, [], 'unchanged ones are not collected again');
  });

  it('when the agent deletes one, it is disabled; one that merely could not be read, or an emptied folder or directory, does not count', async () => {
    const t = setup();
    await teach(t, { text: draft('经验', 'TEAM-BODY') });
    const drop = async (names: string[]) => {
      const { notes } = await t.book.open(A);
      return t.book.harvest({ scope: A, by: BOB, question: 'q', before: notes, files: [], names });
    };
    assert.deepEqual((await drop([])).news, [], 'the whole directory was emptied');
    assert.deepEqual((await drop(FOLDERS)).news, [], 'every file was emptied, and the index is gone too');
    assert.deepEqual((await drop(['MEMORY.md', 'personal/', 'group/'])).news, [], 'the folder is gone');
    const unread = await drop(['MEMORY.md', ...FOLDERS, 'global/n1-paging.md']);
    assert.match(news(unread), /^1 条笔记未收录/, 'still there, only not collected, so not disabled');
    assert.match(await bodies(t, B), /TEAM-BODY/);
    const r = await drop(['MEMORY.md', ...FOLDERS]);
    assert.match(news(r), /已移除笔记：经验/);
    assert.deepEqual(r.notes, []);
    assert.doesNotMatch(await bodies(t, B), /TEAM-BODY|经验要点/);
    await t.book.command('/note on 1', A, DAN);
    assert.match(await bodies(t, B), /TEAM-BODY/);
  });

  it('INV-06: group notes go only to their group, and others can neither see nor touch them; notes can move between global and group, keeping their number and origin', async () => {
    const t = setup();
    await teach(t, { text: draft('经验', 'TEAM-BODY') });
    await teach(t, { file: 'group/p.md', text: draft('群习惯', 'GROUP-BODY') });
    assert.match(await bodies(t, A), /GROUP-BODY/);
    assert.doesNotMatch(await bodies(t, B), /GROUP-BODY/);
    for (const c of ['/note 2', '/note off 2', '/note share 2']) {
      assert.match((await t.book.command(c, B, BOB)) ?? '', /笔记 2 不存在/);
    }
    assert.match((await t.book.command('/note private 1', B, BOB)) ?? '', /并非在该群组中记录/);

    assert.match((await t.book.command('/note private 1', A, BOB)) ?? '', /仅限本群组/);
    assert.deepEqual(t.tree(), ['groups/terminal-group-a/1-paging.md', 'groups/terminal-group-a/2-p.md']);
    assert.match(await bodies(t, A), /TEAM-BODY/);
    assert.doesNotMatch(await bodies(t, B), /TEAM-BODY|经验要点/);
    assert.doesNotMatch((await t.book.command('/notes', B, BOB)) ?? '', /经验|无法连接/);
    // Comparing and writing rules must not leak another group's content either
    for (const id of [1, 2]) {
      assert.equal(typeof (await t.book.compare(id, B)), 'string');
      assert.equal(await t.book.rulePrompt(id, B, BOB, ''), undefined);
    }
    // Comparing a global note in another group does not bring this group's notes along
    await teach(t, { file: 'global/open.md', text: draft('公开', 'OPEN-BODY') });
    assert.doesNotMatch(JSON.stringify(await t.book.compare(3, B)), /TEAM-BODY|GROUP-BODY/);
    assert.match((await t.book.command('/note share 1', A, BOB)) ?? '', /所有群组/);
    assert.match(await bodies(t, B), /TEAM-BODY/);
    assert.match(t.book.signature([1]) ?? '', /（由 dev-dan 提供）/);
    await t.book.command('/note off 1', A, BOB);
    assert.doesNotMatch((await bodies(t, A)) + (await bodies(t, B)), /TEAM-BODY|经验要点/);
    assert.match(t.show('global/1-paging.md'), /enabled: false/);
  });

  it('only the person can see and change a personal one', async () => {
    const t = setup();
    await teach(t, { file: 'personal/p.md', text: draft('短一点', 'PERSON-BODY'), by: BOB });
    for (const c of ['/note 1', '/note off 1', '/note share 1']) {
      assert.match((await t.book.command(c, A, DAN)) ?? '', /笔记 1 不存在/);
    }
    assert.doesNotMatch((await t.book.command('/notes', A, DAN)) ?? '', /短一点/);
    assert.match((await t.book.command('/notes', B, BOB)) ?? '', /短一点/);
    assert.match((await t.book.command('/note share 1', A, BOB)) ?? '', /为个人笔记/);
    await t.book.command('/note off 1', B, BOB);
    assert.deepEqual(await t.book.personal(BOB), []);
  });

  it(`buttons on the card: "don't keep" and "this group only" work at once; someone else's personal note cannot be changed`, async () => {
    const t = setup();
    const r = await teach(t, { text: draft('经验', 'TEAM-BODY') });
    assert.deepEqual(
      r.news[0]?.buttons?.map((b) => b.value),
      ['note:private:1', 'note:off:1'],
    );
    assert.deepEqual(await t.book.press('private', 1, A, BOB), {
      ok: true,
      text: '「经验」已设为仅限本群组（操作人：pm-bob）。',
    });
    assert.doesNotMatch(await bodies(t, B), /TEAM-BODY/);
    assert.equal((await t.book.press('off', 1, B, BOB)).ok, false, 'other groups cannot change it (INV-06)');
    assert.ok((await t.book.press('off', 1, A, BOB)).ok);
    assert.doesNotMatch(await bodies(t, A), /TEAM-BODY/);
    await teach(t, { file: 'personal/p.md', text: draft('短一点', 'PERSON-BODY'), by: BOB });
    assert.equal((await t.book.press('off', 2, A, DAN)).ok, false);
    assert.equal((await t.book.personal(BOB)).length, 1);
  });

  it('a global note changed in another group is updated in place, saying who taught it and who changed it', async () => {
    const t = setup();
    await teach(t, { text: draft('经验', 'OLD-BODY') });
    const { notes } = await t.book.open(B);
    const file = notes[0]?.file as string;
    await teach(t, { file, text: draft('经验', 'FIXED'), by: BOB, scope: B, before: notes });
    assert.deepEqual(t.tree(), ['global/1-paging.md']);
    assert.match(t.show('global/1-paging.md'), /FIXED/);
    assert.match(t.show('global/1-paging.md'), /from_group: "terminal-group-a"/);
    assert.match(t.book.signature([1]) ?? '', /由 dev-dan 提供，pm-bob 修改过/);
  });

  it("someone edits the repository directly: the content is used, authorship follows the brain's records and says so; files added directly are disabled by default", async () => {
    const t = setup();
    await teach(t, { text: draft('经验', 'OLD-BODY') });
    const path = t.tree()[0] as string;
    t.edit(path, (old) => old.replace('OLD-BODY', 'EDITED-BODY').replace('dev-dan', 'ceo'));
    t.edit('global/planted.md', () => draft('种进来的', 'PLANTED-BODY'));
    const all = await bodies(t, B);
    assert.match(all, /EDITED-BODY/);
    assert.match(t.book.signature([1]) ?? '', /由 dev-dan 提供，在仓库中直接修改过/);
    assert.doesNotMatch(all, /ceo|PLANTED-BODY/);
    await t.book.command('/note on 2', A, DAN);
    assert.match(await bodies(t, B), /PLANTED-BODY/);
    assert.match(t.book.signature([2]) ?? '', /来源不明/);
  });

  it('long texts are not cut; one too large to collect names the file, once, and is collected as usual after shrinking', async () => {
    const t = setup();
    const long = '长'.repeat(5000);
    await teach(t, { text: draft('长的', `${long}END`) });
    assert.match(t.show('global/1-paging.md'), /长END/);
    const harvest = (before: SessionNote[], files: { path: string; content: string }[]) =>
      t.book.harvest({
        ...{ scope: A, by: DAN, question: '', before, files },
        names: ['MEMORY.md', ...FOLDERS, 'global/huge.md', ...before.map((n) => n.file)],
      });
    const first = await harvest([], []);
    assert.match(news(first), /1 条笔记未收录 global\/huge\.md：超过 16 KB/);
    const second = await harvest(first.notes, []);
    assert.equal(news(second), '', 'the same file is reported only once');
    await harvest(second.notes, [{ path: 'global/huge.md', content: draft('改小了', 'SMALL-BODY') }]);
    assert.match(await bodies(t, A), /SMALL-BODY/);
  });

  it('the repository cannot be pushed: says it was not noted, keeps the state, and succeeds on the next turn', async () => {
    const t = setup();
    await t.book.open(A);
    renameSync(t.remote, `${t.remote}.gone`);
    const r = await teach(t, { text: draft('经验', 'BODY') });
    assert.ok(r.problem);
    assert.deepEqual(r.notes, []);
    assert.match((await t.book.open(A)).problem ?? '', /./);
    t.fetched.recently = true;
    assert.equal((await t.book.open(A)).problem, undefined, 'fetched a moment ago, so nothing is out of date');
    renameSync(`${t.remote}.gone`, t.remote);
    await teach(t, { text: draft('经验', 'BODY'), before: r.notes });
    assert.equal(t.tree().length, 1);
  });

  it('numbers do not clash when several are collected at once', async () => {
    const t = setup();
    await Promise.all([1, 2, 3, 4].map((i) => teach(t, { file: `global/n${i}.md`, text: draft(`第${i}条`, `B${i}`) })));
    assert.equal(new Set(t.tree().map((p) => /(\d+)-/.exec(p.split('/').pop() as string)?.[1])).size, 4);
  });

  it('the two sides of a comparison differ only in this note; once the note changes, the old result is void', async () => {
    const t = setup();
    await teach(t, { text: draft('经验', 'BODY-ONE') });
    await teach(t, { file: 'global/two.md', text: draft('另一条', 'BODY-TWO') });
    const c = await t.book.compare(1, A);
    assert.ok(typeof c !== 'string');
    assert.equal(c.question, '为什么少一条？');
    assert.equal(c.with.workspace.agentsMd, c.without.workspace.agentsMd);
    const names = (side: typeof c.with) => side.workspace.notes.map((n) => n.path);
    assert.deepEqual(names(c.without), ['global/n2-two.md']);
    assert.deepEqual(names(c.with), ['global/n1-paging.md', 'global/n2-two.md']);
    assert.doesNotMatch(JSON.stringify(c.without), /BODY-ONE|经验要点/);
    t.book.saveComparison(1, 'RESULT');
    assert.equal(await t.book.comparison(1, A), 'RESULT');
    assert.match((await t.book.rulePrompt(1, A, BOB, 'RESULT')) ?? '', /由 dev-dan 提供[\s\S]*BODY-ONE[\s\S]*RESULT/);
    t.edit('global/1-paging.md', (old) => old.replace('BODY-ONE', 'CHANGED'));
    await t.book.open(A);
    assert.equal(await t.book.comparison(1, A), undefined);
  });
});
