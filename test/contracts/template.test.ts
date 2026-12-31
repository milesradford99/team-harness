// A Harness repository set up earlier keeps up with a new template (D-83), with real git.
// A mistake here leaves old repositories on an old version forever, or overwrites what the team wrote on the first
// upgrade.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { seedHarness, syncTemplate, TEMPLATE } from '../../src/config/index.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const lines = (...l: string[]) => `${l.join('\n')}\n`;
const script = (node: number, ...more: string[]) =>
  lines('apt install jq', '', '# Node', `node=${node}`, '', '# 浏览器', 'install chromium', ...more);
const V1 = {
  version: 1,
  files: { 'AGENTS.md': '- 规则一\n', 'README.md': lines('# 说明', '', '旧的措辞', '', '结尾') },
};
const V2 = {
  version: 2,
  files: {
    'AGENTS.md': '- 新的规则一\n',
    'README.md': lines('# 说明', '', '新的措辞', '', '结尾'),
    'env/setup.sh': script(26),
  },
};
const V3 = { version: 3, files: { ...V2.files, 'env/setup.sh': script(27) } };
const V4 = { version: 4, files: { ...V2.files, 'env/setup.sh': script(28) } };
const BY = { channel: 'cli', id: 'ops', name: 'ops' };

async function setup(first: typeof V1 | null = V1) {
  const dir = mkdtempSync(join(tmpdir(), 'th-template-test-'));
  dirs.push(dir);
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x.invalid', ...a], {
      cwd: existsSync(work) ? work : dir,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  git('init', '-q', '--bare', '-b', 'main', remote);
  const at = (name: string) => ({ dataDir: join(dir, name), url: remote, token: () => undefined });
  const o = at('d');
  if (first) await seedHarness(o, BY, first);
  git('clone', '-q', remote, work);
  const read = (path: string) => {
    git('pull', '-q', '--ff-only', 'origin', 'main');
    return existsSync(join(work, path)) ? readFileSync(join(work, path), 'utf8') : undefined;
  };
  const write = (path: string, content: string | undefined) => {
    if (first || git('ls-remote', 'origin')) git('pull', '-q', '--ff-only', 'origin', 'main');
    const file = join(work, path);
    mkdirSync(dirname(file), { recursive: true });
    if (content === undefined) rmSync(file);
    else writeFileSync(file, content);
    git('add', '-A');
    git('commit', '-qm', `改 ${path}`);
    git('push', '-q', 'origin', 'HEAD:main');
  };
  /** The platform refuses direct pushes to the main branch. then: do something else on the remote before refusing. */
  const protect = (then = '') => {
    const hook = join(remote, 'hooks/update');
    writeFileSync(hook, `#!/bin/sh\n[ "$1" = refs/heads/main ] || exit 0\n${then}\nexit 1\n`);
    chmodSync(hook, 0o755);
    return () => rmSync(hook, { force: true });
  };
  const count = () => Number(git('--git-dir', remote, 'rev-list', '--count', '--all'));
  return { o, at, git, read, write, protect, count, remote };
}

describe('a Harness repository keeps up with the template', () => {
  it('a repository nobody touched is replaced as a whole, and the second start does nothing', async () => {
    const t = await setup();
    assert.deepEqual((await syncTemplate(t.o, V2))?.kept, []);
    for (const [path, content] of Object.entries(V2.files)) assert.equal(t.read(path), content);
    const n = t.count();
    assert.equal(await syncTemplate(t.o, V2), undefined);
    assert.equal(await syncTemplate(t.at('另一台机器'), V2), undefined);
    assert.equal(t.count(), n);
  });

  it('what the team wrote stays: rules are left alone, guides and scripts only take what the template changed, and deleted files do not come back', async () => {
    const t = await setup();
    t.write('AGENTS.md', '- 规则一\n- 团队的规则\n');
    t.write('README.md', lines('# 说明', '', '旧的措辞', '', '结尾', '', '团队补充'));
    t.write('docs/业务.md', '背景\n');
    assert.deepEqual((await syncTemplate(t.o, V2))?.changed.sort(), ['README.md', 'env/setup.sh']);
    assert.equal(t.read('AGENTS.md'), '- 规则一\n- 团队的规则\n');
    assert.equal(t.read('README.md'), lines('# 说明', '', '新的措辞', '', '结尾', '', '团队补充'));
    assert.equal(t.read('docs/业务.md'), '背景\n');

    // Once merged, the merged version is the base, and the next upgrade works the same.
    t.write('env/setup.sh', script(26, 'install dig'));
    t.write('README.md', undefined);
    assert.deepEqual(await syncTemplate(t.o, V3), { changed: ['env/setup.sh'], kept: [] });
    assert.equal(t.read('env/setup.sh'), script(27, 'install dig'));
    await syncTemplate(t.o, V4);
    assert.equal(t.read('env/setup.sh'), script(28, 'install dig'));
    assert.equal(t.read('README.md'), undefined);
  });

  it("conflicts with the team's changes: keeps the team's and says so once; an emptied script means disabled, not a conflict", async () => {
    const t = await setup(V2);
    t.write('env/setup.sh', script(20));
    const n = t.count();
    assert.deepEqual(await syncTemplate(t.o, V3), { changed: [], kept: ['env/setup.sh'] });
    assert.equal(await syncTemplate(t.o, V3), undefined);
    assert.equal(t.count(), n, 'nothing is committed or pushed without changes');
    assert.equal(t.read('env/setup.sh'), script(20));
    t.write('env/setup.sh', '');
    assert.equal(await syncTemplate(t.o, V4), undefined);
    assert.equal(t.read('env/setup.sh'), '');
  });

  it("a repository not started from the template is not changed at all, and neither are the team's own files of the same name", async () => {
    const own = await setup(null);
    own.write('README.md', V1.files['README.md']);
    const n = own.count();
    assert.equal(await syncTemplate(own.o, V2), undefined);
    assert.equal(own.count(), n);

    const t = await setup();
    t.write('env/setup.sh', 'echo 团队的\n');
    await syncTemplate(t.o, V2);
    assert.equal(t.read('env/setup.sh'), 'echo 团队的\n');
  });

  it('recognizes early repositories without a version', async () => {
    for (const title of ['初始化 Harness 仓库', '团队的 harness 仓库骨架']) {
      const t = await setup(null);
      writeFileSync(join(t.remote, '../work/README.md'), V1.files['README.md']);
      t.git('add', '-A');
      t.git('-c', 'user.email=brain@team-harness.invalid', 'commit', '-qm', title);
      t.git('push', '-q', 'origin', 'HEAD:main');
      await syncTemplate(t.o, V2);
      assert.equal(t.read('README.md'), V2.files['README.md']);
      assert.equal(t.read('env/setup.sh'), script(26));
    }
  });

  it("protected main branch: pushed as a branch and said once; it keeps following after a squash merge, with the team's changes intact", async () => {
    const t = await setup();
    t.write('AGENTS.md', '- 团队的规则\n');
    let open = t.protect();
    const branch = 'team-harness/template-2';
    assert.deepEqual(await syncTemplate(t.o, V2), { changed: ['README.md', 'env/setup.sh'], kept: [], branch });
    assert.equal(t.read('README.md'), V1.files['README.md']);
    assert.equal(await syncTemplate(t.o, V2), undefined);
    assert.equal(await syncTemplate(t.at('另一台机器'), V2), undefined);

    open();
    t.git('fetch', '-q', 'origin', branch);
    t.git('merge', '-q', '--squash', 'FETCH_HEAD');
    t.git('commit', '-qm', '更新模板 (#1)');
    t.git('push', '-q', 'origin', 'HEAD:main');
    t.write('env/setup.sh', script(26, 'install dig'));
    open = t.protect();
    assert.deepEqual(await syncTemplate(t.o, V3), {
      changed: ['env/setup.sh'],
      kept: [],
      branch: 'team-harness/template-3',
    });
    open();
    t.git('fetch', '-q', 'origin', 'team-harness/template-3');
    t.git('merge', '-q', '--no-edit', 'FETCH_HEAD');
    t.git('push', '-q', 'origin', 'HEAD:main');
    assert.equal(t.read('env/setup.sh'), script(27, 'install dig'));
    assert.deepEqual(await syncTemplate(t.o, V4), { changed: ['env/setup.sh'], kept: [] });
    assert.equal(t.read('env/setup.sh'), script(28, 'install dig'));
  });

  it('a new commit lands on the main branch during the push: goes on top of it instead of becoming a branch', async () => {
    const t = await setup();
    t.write('docs/a.md', 'a\n');
    const late = t.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', '刚合并的');
    t.git('push', '-q', 'origin', `${late}:refs/heads/late`);
    t.protect(`rm "$0"; git update-ref refs/heads/main ${late}`);
    assert.equal((await syncTemplate(t.o, V2))?.branch, undefined);
    assert.equal(t.read('README.md'), V2.files['README.md']);
    assert.match(t.git('log', '--format=%s'), /刚合并的/);
  });

  it('rolling back to an old version does not turn the repository back', async () => {
    const t = await setup(V2);
    assert.equal(await syncTemplate(t.o, V1), undefined);
    assert.equal(t.read('README.md'), V2.files['README.md']);
  });

  it('a changed template needs a higher version, or existing repositories do not follow', () => {
    const print = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
    // The language is fixed at load time, so the English one comes from another process.
    const url = new URL('../../src/config/index.ts', import.meta.url);
    const code = `import { TEMPLATE } from '${url}'; process.stdout.write(JSON.stringify(TEMPLATE))`;
    const env = { ...process.env, TEAM_HARNESS_LANGUAGE: 'en' };
    const english = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
    assert.doesNotMatch(english, /\p{Script=Han}/u);
    const why = '模板变了：把 skeleton.ts 里的 version 加一，再更新这里的指纹';
    assert.deepEqual([JSON.stringify(TEMPLATE), english].map(print), ['575563f6b14b4fcc', '5f747989f3c69d9e'], why);
  });
});
