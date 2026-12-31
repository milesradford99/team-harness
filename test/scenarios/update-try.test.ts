// Acceptance (D-94): unmerged branches and PRs can be installed to try; one that does not start is rolled back, and
// ending the trial returns to the version before it. How the machine is set up is in test/support/installed.ts.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Versions } from '../../src/config/index.ts';
import { git, type Installed, install } from '../support/installed.ts';
import { Lab } from '../support/lab.ts';
import { text } from '../support/web-client.ts';

const lab = new Lab([], { onDisk: true });
let machine: Installed;
let upstream: Installed['upstream'];
let prefix: Installed['prefix'];
let dataDir: Installed['dataDir'];
let web: Installed['web'];
let versions: Installed['versions'];
let run: Installed['run'];
let version: Installed['version'];
let pulse: Installed['pulse'];
let merge: Installed['merge'];
let settled: Installed['settled'];
/** The version before the trial, and the one being tried. */
let home: string;
let trial: string;

before(async () => {
  await lab.start('git', 'npm', 'tar');
  machine = await install(lab);
  ({ upstream, prefix, dataDir, web, versions, run, version, pulse, merge, settled } = machine);
});
after(async () => {
  await machine?.stop();
  await lab.close();
});

/**
 * Commits a change on a branch as the latest commit of PR pr, then returns to main. Returns the version ID after
 * installing.
 */
function propose(
  branch: string,
  pr: number | undefined,
  subject: string,
  file: string,
  change: (old: string) => string,
) {
  git(upstream, 'checkout', '-q', '-B', branch);
  const id = merge(subject, file, change);
  if (pr) for (const ref of ['head', 'merge']) git(upstream, 'update-ref', `refs/pull/${pr}/${ref}`, 'HEAD');
  git(upstream, 'checkout', '-q', 'main');
  return id;
}

/** Reads the branches that can be tried again. */
async function branches() {
  await web.open('version');
  await web.press('version-check');
  return text(await web.part('branches'));
}

describe('trying a version that is not merged', { timeout: 600_000 }, () => {
  it('trying a PR: lists unmerged branches, installs and switches, and keeps reminding that this is a trial; does not install a commit nobody has seen (D-94)', async () => {
    home = await version();
    merge('主干有两个提交', 'README.md', (s) => `\n${s}`);
    git(upstream, 'branch', 'merged', 'HEAD~1');
    git(upstream, 'update-ref', 'refs/pull/6/head', 'HEAD~1');
    trial = propose('feature', 7, '试一试', 'src/brain/help.ts', (s) =>
      s.replace('an AI agent service shared by a team', '试用版'),
    );
    propose('closed', 5, '不要了', 'README.md', (s) => `${s}\n\n`);
    git(upstream, 'update-ref', '-d', 'refs/pull/5/merge');
    merge('主干又前进了', 'README.md', (s) => `${s}\n`);
    const list = await branches();
    assert.match(
      list,
      new RegExp(
        `PR #7 feature 试一试 ${trial.slice(-7)} 比默认分支多 1 项改动，少 1 项.*缺少默认分支上的 1 项改动.*其他分支（1）.*PR #5 closed 不要了`,
      ),
    );
    assert.doesNotMatch(list, /merged|PR #6/);
    const evil = await web.raw('do/try', { method: 'POST', body: `name=feature&id=${trial}` });
    assert.equal(evil.status, 403, 'clicks from any page but its own do not count (INV-12)');
    assert.match(
      text((await web.press('try', { name: 'feature', id: '0.1.0-0000000' })).body),
      /已有新的改动或已被删除/,
    );

    assert.match(text((await web.press('try', { name: 'feature', id: trial })).body), /正在安装 PR #7（feature）/);
    const page = await settled();
    assert.match(page, new RegExp(`已切换到版本 ${trial}.*正在试用 PR #7（feature）。结束后恢复到版本 ${home}`));
    assert.equal(pulse(), trial);
    assert.match((await run('--help')).stdout, /试用版/);
    assert.match(text((await web.open('')).body), /正在试用 PR #7（feature）/);
  });

  it('trying several in a row: one that does not start is rolled back automatically; the version before the trial and its backup are kept, and ending the trial returns to it (D-94)', async () => {
    const again = propose('feature', 7, '再改一点', 'src/brain/help.ts', (s) => `${s}\n`);
    const other = propose('other', undefined, '另一个', 'src/brain/help.ts', (s) => `${s}\n\n`);
    const broken = propose('broken', 8, '改坏了', 'src/brain/main.ts', (s) =>
      s.replace('  const settings = settingsOf(dataDir);', "  throw new SetupError('这个分支有问题');"),
    );
    for (const [name, id] of [
      ['feature', again],
      ['other', other],
    ] as const) {
      await branches();
      await web.press('try', { name, id });
      assert.match(await settled(), new RegExp(`已切换到版本 ${id}.*结束后恢复到版本 ${home}`));
    }
    await branches();
    await web.press('try', { name: 'broken', id: broken });
    assert.match(await settled(), new RegExp(`版本 ${broken} 未能启动。已恢复到 ${other}.*这个分支有问题`));
    assert.equal(pulse(), other);
    assert.ok(versions().includes(home), 'kept in addition to the usual number');
    const saved = readdirSync(join(dataDir, 'backups'));
    for (const kind of ['db', 'config.json'])
      assert.ok(
        saved.some((f) => f.endsWith(`-${home}.${kind}`)),
        kind,
      );

    await web.press('rollback', { id: home });
    assert.match(await settled(), new RegExp(`已切换到版本 ${home}`));
    assert.equal(pulse(), home);
    assert.doesNotMatch(text((await web.open('version')).body), /结束试用/);
  });

  it('the command line can end a trial too; updating to the default branch during a trial ends it (D-94)', async () => {
    await web.press('rollback', { id: trial });
    assert.match(await settled(), /正在试用 PR #7/);
    assert.match((await run('rollback')).stdout, new RegExp(`已切换到版本 ${home}`));
    await run('rollback', trial);
    git(upstream, 'merge', '-q', '--no-edit', 'feature');
    const up = await run('update');
    assert.match(up.stdout, /已切换到版本/, up.stderr);
    const installed = new Versions(join(prefix, 'lib/team-harness'));
    assert.equal(installed.current?.trial, undefined);
    assert.equal(installed.home?.id, installed.current?.id);
  });
});
