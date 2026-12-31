// Acceptance (D-76): installed with install.sh, updated in the admin console to a new version in the repository, then
// rolled back; when the new version does not start or cannot be installed, the old service is not affected.
// How the machine is set up is in test/support/installed.ts; trying unmerged branches and PRs is in update-try.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Versions } from '../../src/config/index.ts';
import { until } from '../support/brain.ts';
import { fakeSystemd, servicePid } from '../support/fake-systemd.ts';
import { BIG_FILE, CHAT, git, type Installed, install, ROOT } from '../support/installed.ts';
import { bash, Lab } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { onDisk: true });
let machine: Installed;
let upstream: Installed['upstream'];
let prefix: Installed['prefix'];
let dataDir: Installed['dataDir'];
let units: Installed['units'];
let feishu: Installed['feishu'];
let web: Installed['web'];
let first: Installed['first'];
let versions: Installed['versions'];
let run: Installed['run'];
let version: Installed['version'];
let pulse: Installed['pulse'];
let merge: Installed['merge'];
let settled: Installed['settled'];
let second: string;

before(async () => {
  await lab.start('git', 'npm', 'tar');
  machine = await install(lab);
  ({ upstream, prefix, dataDir, units, feishu, web, first, versions, run, version, pulse, merge, settled } = machine);
});
after(async () => {
  await machine?.stop();
  await lab.close();
});

/** Says something in the group and waits until the answer has want. */
async function ask(said: string, want: RegExp) {
  const { message } = feishu.say({ chat: CHAT, user: 'ou_pm', text: said, mention: true });
  const seen = () => feishu.botTexts(message.thread_id as string).join('\n');
  await until(() => want.test(seen()), 90_000, `answers ${said}`).catch((e) => assert.fail(`${e.message}\n${seen()}`));
}

/**
 * How many admin console processes there are: the one first started in the terminal, plus the one in use after changing
 * versions.
 */
const consoles = () =>
  spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' })
    .stdout.split('\n')
    .filter((l) => l.includes(`--data-dir ${dataDir}`) && !/ start --data-dir /.test(l)).length;

describe('updating and rolling back in the admin console', { timeout: 600_000 }, () => {
  it('the installed version carries its commit; without new changes it says it is up to date', async () => {
    assert.equal(first, `0.1.0-${git(upstream, 'rev-parse', 'HEAD').slice(0, 7)}`);
    assert.match(text((await web.open('version')).body), new RegExp(`版本 ${first} .*最后一项改动 第一版`));
    assert.match(text(await web.part('latest')), /已是最新版本/);
    assert.equal(pulse(), first);
  });

  it('lists the changes in the new version; Update moves both the service and the admin console to it, with the same page address, all data and a backup from before', async () => {
    second = merge('帮助里加一句', 'src/brain/help.ts', (s) =>
      s.replace('an AI agent service shared by a team', '第二版'),
    );
    await web.press('version-check');
    assert.match(text(await web.part('latest')), new RegExp(`${second}.*包含的改动（1）.*帮助里加一句`));
    const evil = await web.raw('do/update', { method: 'POST', body: `id=${second}` });
    assert.equal(evil.status, 403, 'clicks from any page but its own do not count (INV-12)');
    assert.match(text((await web.press('update', { id: '0.1.0-0000000' })).body), /出现了更新的版本/);

    const old = servicePid(units);
    assert.match(text((await web.press('update', { id: second })).body), new RegExp(`正在更新到 ${second}`));
    assert.match(await settled(), new RegExp(`已切换到版本 ${second}.*版本 ${second}`));
    assert.equal(await version(), second);
    assert.match((await run('--help')).stdout, /第二版/);
    assert.equal(consoles(), 2);
    assert.notEqual(servicePid(units), old);
    assert.equal(pulse(), second);
    const [config = '', saved = ''] = readdirSync(join(dataDir, 'backups')).sort();
    assert.equal(
      readFileSync(join(dataDir, 'backups', config), 'utf8'),
      readFileSync(join(dataDir, 'config.json'), 'utf8'),
    );
    assert.match(saved, new RegExp(`${first}\\.db$`));
    for (const f of [config, saved]) assert.equal(statSync(join(dataDir, 'backups', f)).mode & 0o777, 0o600);
  });

  it('answers in the sandbox as usual after the update; the installed program cannot be changed from the sandbox (INV-12)', async () => {
    await ask('还在吗', /收到「.*还在吗/);
    const target = join(prefix, 'lib/team-harness/versions', second, 'dist/brain/cli.js');
    const before = readFileSync(target, 'utf8');
    lab.scripts.evil = bash(
      `echo evil >> ${target} && echo WROTE; ln -sfn /tmp ${prefix}/lib/team-harness/current; echo END`,
    );
    await ask('SCRIPT:evil x', /OUT<<[\s\S]*END/);
    assert.equal(readFileSync(target, 'utf8'), before);
    assert.equal(await version(), second);
  });

  it('rolling back needs no network: the old version is back, changes made after the update stay, and large files the versions share are stored once', async () => {
    const [a, b] = [first, second].map((v) => statSync(join(prefix, 'lib/team-harness/versions', v, BIG_FILE)).ino);
    assert.equal(a, b);
    assert.equal((await run('admin', 'add', 'feishu:on_after')).status, 0);
    assert.match(text((await web.press('rollback', { id: first })).body), new RegExp(`正在回滚到 ${first}`));
    assert.match(await settled(), new RegExp(`已切换到版本 ${first}`));
    assert.equal(await version(), first);
    assert.equal(pulse(), first);
    assert.match((await run('admin')).stdout, /on_after/);
    assert.equal(consoles(), 2, 'another change of version leaves no extra old admin console');
    assert.match(text(await web.part('latest')), new RegExp(second), 'can update again');
  });

  it('the new version does not start: goes back to the old one automatically, says why and does not keep it', async () => {
    const broken = merge('改坏了启动', 'src/brain/main.ts', (s) =>
      s.replace('  const settings = settingsOf(dataDir);', "  throw new SetupError('这一版有问题');"),
    );
    await web.press('version-check');
    await web.part('latest');
    await web.press('update', { id: broken });
    const said = await settled();
    assert.match(said, new RegExp(`版本 ${broken} 未能启动。已恢复到 ${first}，服务运行正常。.*这一版有问题`));
    assert.equal(await version(), first);
    assert.equal(pulse(), first);
    assert.deepEqual(versions(), [first, second].sort());
  });

  it('it cannot be installed: nothing changed, and the service did not restart', async () => {
    const bad = merge('改坏了构建', 'scripts/build.ts', () => "throw new Error('构建不了');\n");
    const pid = servicePid(units);
    await web.press('version-check');
    await web.part('latest');
    await web.press('update', { id: bad });
    assert.match(await settled(), /构建不了/);
    assert.equal(servicePid(units), pid);
    assert.equal(await version(), first);
    assert.ok(!existsSync(join(prefix, 'lib/team-harness/staging')));
  });

  it('changing the language in General settings: same page address, one service restart, and both sides use the new language', async () => {
    const pid = servicePid(units);
    const heading = async (want: RegExp) => {
      const seen = async () => text((await web.open('system').catch(() => ({ body: '' }))).body);
      for (const end = Date.now() + 30_000; !want.test(await seen()); await delay(200))
        assert.ok(Date.now() < end, await seen());
    };
    await heading(/语言：中文/);
    await web.press('language', { to: 'en' });
    await heading(/Language: English/);
    assert.notEqual(servicePid(units), pid);
    assert.match((await run('--help')).stdout, /shared by a team/);
    await web.press('language', { to: 'zh' });
    await heading(/语言：中文/);
    assert.equal(consoles(), 2);
  });

  it('the command line does the same: updates after a fix, then goes back to the previous one', async () => {
    merge('修好构建', 'scripts/build.ts', () => readFileSync(join(ROOT, 'scripts/build.ts'), 'utf8'));
    const fixed = merge('修好启动', 'src/brain/main.ts', () => readFileSync(join(ROOT, 'src/brain/main.ts'), 'utf8'));
    const up = await run('update');
    assert.match(up.stdout, new RegExp(`最新版本 ${fixed}，包含 5 项改动[\\s\\S]*已切换到版本 ${fixed}`), up.stderr);
    assert.match(text((await web.open('version')).body), /版本已在其他窗口中更改/);
    const back = await run('rollback');
    assert.match(back.stdout, new RegExp(`已切换到版本 ${second}`), back.stderr);
    assert.equal(pulse(), second);
    assert.equal(realpathSync(join(prefix, 'lib/team-harness/current')).endsWith(second), true);

    // The version changed without a service restart (when it runs in a terminal, for example): the overview says so,
    // and a restart brings the current version.
    assert.doesNotMatch(text((await web.open('')).body), /服务仍在运行版本/);
    new Versions(join(prefix, 'lib/team-harness')).use(fixed);
    const said = new RegExp(`服务仍在运行版本 ${second}，重启后使用当前版本 ${fixed}`);
    assert.match(text((await web.open('')).body), said);
    await web.press('restart');
    assert.equal(pulse(), fixed);
    assert.doesNotMatch(text((await web.open('')).body), /服务仍在运行版本/);
  });

  it('uninstalling on the "Service status" page with all data: a backup first, then the service, the program, the command and the data are gone and the process of the page ends', async () => {
    const home = lab.dir('home-');
    const env = { ...fakeSystemd(units), HOME: home };
    const page = await WebClient.start(join(prefix, 'bin/team-harness'), ['--data-dir', dataDir], env);
    assert.match(text((await page.open('status')).body), /停止服务.*卸载.*卸载并删除数据/);
    assert.match(text((await page.press('uninstall', { data: 'delete', name: 'x' })).body), /未删除任何内容/);
    assert.ok(servicePid(units));
    const said = text((await page.press('uninstall', { data: 'delete', name: 'team-harness' })).body);
    assert.match(said, /Team Harness 已卸载.*备份文件/);
    assert.doesNotMatch(said, /未能完全删除/);
    assert.equal(servicePid(units), undefined);
    for (const gone of [dataDir, join(prefix, 'lib/team-harness'), join(prefix, 'bin/team-harness')])
      assert.ok(!existsSync(gone), gone);
    const [file = ''] = readdirSync(home).filter((f) => f.endsWith('.tar.gz'));
    assert.ok(said.includes(join(home, file)));
    const closed = () =>
      page
        .open('')
        .then(() => false)
        .catch(() => true);
    for (const end = Date.now() + 30_000; !(await closed()); await delay(200)) assert.ok(Date.now() < end);
    assert.ok(!existsSync(dataDir), 'nothing brings it back');
  });
});
