// Where the setup script of the shared environment comes from (D-75): the repository's if it has one, the default if
// not, and none if it is left empty.
// A mistake here means a team that wrote no script has no shared environment, or cannot turn it off. The default script
// itself is verified by maintainers building it on a real Ubuntu.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { DEFAULT_SETUP } from './default-setup.ts';
import { createHarnessRepo } from './harness.ts';

const dir = mkdtempSync(join(tmpdir(), 'th-setup-'));
after(() => rmSync(dir, { recursive: true, force: true }));

it('decides nothing until the repository was fetched; no script means the default, a script is used, and an empty one stays empty', async () => {
  const work = join(dir, 'work');
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.invalid', ...a], { cwd: work, stdio: 'pipe' });
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'x');
  };
  mkdirSync(work);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(work, 'AGENTS.md'), '# 规则\n');
  commit();
  const repo = createHarnessRepo({ dataDir: join(dir, 'd'), url: work, token: () => undefined });
  assert.equal(await repo.setup(), undefined);

  await repo.refresh();
  assert.equal(await repo.setup(), DEFAULT_SETUP);
  // The optional parts must work once the leading # is removed.
  const all = DEFAULT_SETUP.replace(/^#(?=[a-z])/gm, '');
  assert.match(all, /^go=.*[\s\S]*^apt-get install .* postgresql /m);
  for (const input of [DEFAULT_SETUP, all]) execFileSync('bash', ['-n'], { input });

  mkdirSync(join(work, 'env'));
  for (const script of ['echo own\n', '']) {
    writeFileSync(join(work, 'env/setup.sh'), script);
    commit();
    await repo.refresh();
    assert.equal(await repo.setup(), script);
  }
});
