// Installing on a Mac (D-122) with the real install.sh and the programs of a Mac faked. What install.sh does in the virtual
// machine is the same as on Linux and tested there.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configure } from '../../test/support/brain.ts';
import { fakeMac } from '../../test/support/fake-mac.ts';
import { testPort } from '../../test/support/ports.ts';
import { ask } from './control.ts';
import { vmSize } from './system.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

it('gives the virtual machine a third of the memory, from 2 to 6 GB, and at most 4 processors', () => {
  const sizes = [4, 8, 16, 18, 32].map((gb) => vmSize(gb * 1024 ** 3, 10).memory);
  assert.deepEqual([sizes, vmSize(8 * 1024 ** 3, 2).cpus], [[2, 2, 5, 6, 6], 2]);
  assert.equal(vmSize(8 * 1024 ** 3, 10).cpus, 4);
});

describe('installing on a Mac', { timeout: 120_000 }, () => {
  let dir = '';
  let env: NodeJS.ProcessEnv = {};
  const root = () => join(dir, 'home/.team-harness-vm');
  const clone = () => join(dir, 'clone');
  const daemon = () => join(dir, 'daemons/com.team-harness.vm.plist');
  const read = (file: string) => readFileSync(join(dir, file), 'utf8');
  const calls = (what: string) =>
    read('calls')
      .split('\n')
      .filter((l) => l.startsWith(what));
  const run = (command: string, args: string[], input = '') =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn(command, args, { env, cwd: dir });
      let out = '';
      for (const s of [p.stdout, p.stderr])
        s.on('data', (b) => {
          out += b;
        });
      p.stdin.on('error', () => {});
      p.stdin.end(input);
      p.on('close', (code) => done({ code, out }));
    });
  const install = () => run('bash', [join(clone(), 'install.sh'), '--no-start']);

  before(() => {
    dir = mkdtempSync(join(homedir(), '.th-mac-'));
    for (const d of ['home', 'data', 'daemons', 'clone/src/lang/zh', 'clone/node_modules/x', 'web'])
      mkdirSync(join(dir, d), { recursive: true });
    const program = fakeMac(dir, root(), join(dir, 'data'));
    configure(join(dir, 'data'), { modelUrl: 'http://127.0.0.1:9' });
    writeFileSync(join(dir, 'none'), '');
    for (const f of ['install.sh', 'src/host', 'src/lang/index.ts', 'src/lang/text.ts', 'src/lang/zh/host.json'])
      cpSync(join(REPO, f), join(clone(), f), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', clone()]);
    execFileSync('git', ['-C', clone(), 'remote', 'add', 'origin', 'https://example.com/th.git']);
    // Node.js as nodejs.org has it, except that it starts the one of this machine.
    const node = 'node-v26.0.0-darwin-x64';
    mkdirSync(join(dir, node, 'bin'), { recursive: true });
    for (const p of ['node', 'npm']) {
      writeFileSync(join(dir, node, 'bin', p), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`);
      chmodSync(join(dir, node, 'bin', p), 0o755);
    }
    execFileSync('tar', ['-czf', join(dir, 'web', `${node}.tar.gz`), '-C', dir, node]);
    const sum = createHash('sha256')
      .update(readFileSync(join(dir, 'web', `${node}.tar.gz`)))
      .digest('hex');
    const other = `${'0'.repeat(64)}  node-v26.0.0-linux-x64.tar.gz`;
    writeFileSync(join(dir, 'web/SHASUMS256.txt'), `${other}\n${sum}  ${node}.tar.gz\n`);
    program('uname', '[ "$1" = -m ] && echo x86_64 || echo Darwin');
    program('sw_vers', 'echo 26.5.2');
    program('sysctl', `cat ${dir}/virtual`);
    program('df', `printf 'Filesystem\\nx 1 2 %s\\n' "$(cat ${dir}/free)"`);
    program('scutil', `printf '  HTTPSEnable : 1\\n  HTTPSPort : 7890\\n  HTTPSProxy : 127.0.0.1\\n'`);
    program('nc', `[ -e ${dir}/console ]`);
    program('sha256sum', 'exit 127');
    program('shasum', `shift 2; exec ${execFileSync('which', ['sha256sum'], { encoding: 'utf8' }).trim()} "$@"`);
    // Whatever is not there is a file with the wrong content.
    program(
      'curl',
      `echo "curl $* via $HTTPS_PROXY" >> ${dir}/calls
[ ! -e ${dir}/offline ] || { echo 'curl: (6) no network' >&2; exit 6; }
while [ $# -gt 0 ]; do case $1 in -o) to=$2; shift;; http*) url=$1;; esac; shift; done
cat "${dir}/web/\${url##*/}" > "$to" 2>/dev/null || echo wrong > "$to"`,
    );
    program('sudo', `echo "sudo $*" >> ${dir}/calls; [ ! -e ${dir}/refused ] || exit 1; exec "$@"`);
    program('install', 'shift 6; exec cp "$1" "$2"');
    // Starts what the file says, with nothing but what is in it.
    program(
      'launchctl',
      `echo "launchctl $*" >> ${dir}/calls
[ "$1" = bootstrap ] || exit 0
exec setsid '${process.execPath}' -e '
const text = require("fs").readFileSync(process.argv[1], "utf8");
const strings = (s) => [...s.matchAll(/<string>(.*?)<.string>/g)].map((m) => m[1].replaceAll("&amp;", "&"));
const part = (key) => text.split("<key>" + key + "</key>")[1].split("\\n")[0];
const names = [...part("EnvironmentVariables").matchAll(/<key>(.*?)<.key>/g)].map((m) => m[1]);
const env = Object.fromEntries(strings(part("EnvironmentVariables")).map((v, i) => [names[i], v]));
const [command, ...args] = strings(part("ProgramArguments"));
const log = require("fs").openSync(strings(part("StandardOutPath"))[0], "a");
Object.assign(env, { TH_OUTSIDE: process.env.TH_OUTSIDE, TH_HOST_SYSTEM: "darwin", TH_HOST_LOOK_MS: process.env.TH_HOST_LOOK_MS, TH_HOST_PROXY_PORT: process.env.TH_HOST_PROXY_PORT, PATH: process.env.PATH });
require("child_process").spawn(command, args, { env, detached: true, stdio: ["ignore", log, log] }).unref();
' "$3"`,
    );
    for (const [name, text] of [
      ['virtual', '1'],
      ['free', '100'],
    ] as const)
      writeFileSync(join(dir, name), text);
    env = {
      HOME: join(dir, 'home'),
      USER: process.env.USER,
      SHELL: '/bin/zsh',
      TEAM_HARNESS_LANGUAGE: 'zh',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      TH_OUTSIDE: join(dir, 'inside/outside.json'),
      TH_HOST_SYSTEM: 'darwin',
      TH_HOST_LOOK_MS: '100',
      TH_HOST_PROXY_PORT: String(testPort()),
      TH_HOST_DAEMONS: join(dir, 'daemons'),
      TH_HOST_APPS: join(dir, 'apps'),
    };
  });
  after(async () => {
    await ask('stop', root());
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('stops before downloading anything if the Mac cannot run it, and says what to do', async () => {
    for (const [file, bad, good, said] of [
      ['virtual', '0', '1', /无法运行虚拟机/],
      ['free', '14', '100', /可用磁盘空间不足 15 GB[\s\S]*清理磁盘/],
      ['console', '', undefined, /端口 17788 已被占用[\s\S]*lsof/],
    ] as const) {
      writeFileSync(join(dir, file), bad);
      const { code, out } = await install();
      assert.deepEqual([code, said.test(out)], [1, true], out);
      if (good === undefined) rmSync(join(dir, file));
      else writeFileSync(join(dir, file), good);
    }
    assert.deepEqual([calls('curl'), existsSync(root())], [[], false]);
  });

  it('without a network it says what to check, not to install a Node.js it would not use', async () => {
    writeFileSync(join(dir, 'offline'), '');
    const { code, out } = await install();
    rmSync(join(dir, 'offline'));
    assert.deepEqual(
      [code, /no network[\s\S]*确认这台 Mac 能打开/.test(out), /手动安装/.test(out)],
      [1, true, false],
      out,
    );
    assert.match(
      calls('curl').join('\n'),
      /SHASUMS256\.txt .* via http:\/\/127\.0\.0\.1:7890/,
      'the proxy of the system',
    );
  });

  it('downloads Node.js for the Mac, and refuses a Lima that is not the expected one', async () => {
    const { code, out } = await install();
    assert.deepEqual([code, /Lima 的校验值不对[\s\S]*再次运行 install\.sh/.test(out)], [1, true], out);
    assert.match(calls('curl').join('\n'), /node-v26\.0\.0-darwin-x64\.tar\.gz[\s\S]*lima-2\.3\.2-Darwin-/);
    assert.deepEqual(readdirSync(root()), ['node'], 'nothing half done is left');
  });

  it('goes on from there: creates the virtual machine, installs in it, and starts with the computer', async () => {
    mkdirSync(join(root(), 'lima/bin'), { recursive: true });
    symlinkSync(join(dir, 'bin/limactl'), join(root(), 'lima/bin/limactl'));
    writeFileSync(join(dir, 'broken'), '');
    const half = await install();
    assert.deepEqual([half.code, calls('delete')], [1, []], half.out);
    rmSync(join(dir, 'broken'));
    const { code, out } = await install();
    assert.equal(code, 0, out);
    assert.equal(calls('delete').length, 1, 'the one that was not finished is created again');
    const [, created = '', ...more] = calls('start');
    assert.match(created, /--name=th --memory=[2-6] --cpus=[1-4] .*versions\/\w+\/src\/host\/vm\.yaml$/);
    assert.deepEqual(more, []);
    assert.deepEqual(calls('way'), ['way up', 'way up', 'way inside'], 'it reaches the network while it is installed');
    const arrived = read('arrived').split('\n');
    for (const f of ['install.sh', 'src/host', '.git/config']) assert.ok(arrived.includes(f), f);
    assert.ok(!arrived.includes('node_modules'));
    assert.ok((await ask('status', root()))?.service, 'started by the system with what the file says');
    assert.match(readFileSync(daemon(), 'utf8'), new RegExp(`<key>UserName</key><string>${userInfo().username}<`));
    assert.match(read('home/.zshrc'), /\.local\/bin/);
    const command = await run(join(dir, 'home/.local/bin/team-harness'), ['vm']);
    assert.match(command.out, /正在运行[\s\S]*已连接/);
    assert.equal(
      execFileSync('git', ['-C', join(root(), 'source.git'), 'remote', 'get-url', 'origin'], { encoding: 'utf8' }),
      'https://example.com/th.git\n',
    );
    assert.equal(calls('sudo').length, 1);
  });

  it('running it again upgrades both sides without the password and without stopping the virtual machine', async () => {
    rmSync(join(dir, 'arrived'));
    const first = read('home/.team-harness-vm/current');
    writeFileSync(join(clone(), 'src/host/new.ts'), '// new\n');
    const { code, out } = await install();
    assert.equal(code, 0, out);
    const now = read('home/.team-harness-vm/current');
    assert.notEqual(now, first);
    assert.equal((await ask('status', root()))?.version, now, 'the new one is the one that runs');
    assert.ok(read('arrived').includes('src/host'));
    assert.deepEqual(
      [calls('sudo').length, calls('start').length, calls('stop').length, calls('delete').length],
      [1, 2, 0, 1],
    );
    assert.ok((await ask('status', root()))?.service);
  });

  it('without administrator rights everything works except starting with the computer, and it says so', async () => {
    rmSync(daemon());
    writeFileSync(join(dir, 'refused'), '');
    const { code, out } = await install();
    assert.deepEqual([code, /电脑重启后不会自动启动/.test(out)], [0, true], out);
    rmSync(join(dir, 'refused'));
  });

  it('with them the next time, it starts with the computer after all', async () => {
    assert.equal((await install()).code, 0);
    assert.ok(existsSync(daemon()));
  });

  it('from a package it needs neither git nor a download of Node.js, and gets updates from GitHub', async () => {
    const at = join(root(), 'package');
    mkdirSync(at);
    renameSync(clone(), join(at, 'source'));
    renameSync(join(root(), 'node'), join(at, 'node'));
    rmSync(join(at, 'node/bin/npm'));
    writeFileSync(join(at, 'from'), 'https://github.com/example/th\n');
    const git = join(dir, 'bin/git');
    writeFileSync(git, `#!/bin/sh\necho "git $*" >> ${dir}/calls\nexit 1\n`, { mode: 0o755 });
    const before = calls('curl').length;
    await run(join(dir, 'home/.local/bin/team-harness'), ['vm', 'stop']);
    rmSync(join(root(), 'command'));
    const early = await run(process.execPath, [join(root(), 'launch.ts'), 'run']);
    assert.deepEqual([early.code, await ask('status', root())], [0, undefined], 'not before everything is installed');
    env.TH_HOST_PACKAGE = at;
    const { code, out } = await run('bash', [join(at, 'source/install.sh'), '--no-start']);
    delete env.TH_HOST_PACKAGE;
    rmSync(git);
    assert.equal(code, 0, out);
    assert.deepEqual([calls('git'), calls('curl').length], [[], before]);
    assert.equal(read('home/.team-harness-vm/source'), 'https://github.com/example/th');
    assert.ok(!existsSync(join(root(), 'source.git')));
    assert.ok(read('arrived').includes('.git/config'), 'the service inside still knows its version');
  });

  it('uninstalls only after a backup and the name, and then leaves nothing', async () => {
    const command = join(dir, 'home/.local/bin/team-harness');
    const no = await run(command, ['vm', 'uninstall'], 'yes\n');
    assert.deepEqual([no.code, /没有删除任何内容/.test(no.out)], [1, true], no.out);
    const backups = () => readdirSync(join(dir, 'home')).filter((f) => f.endsWith('.tar.gz')).length;
    assert.deepEqual([backups(), existsSync(join(dir, 'on')), existsSync(daemon())], [1, true, true]);
    // What the package has added.
    mkdirSync(join(dir, 'apps/Team Harness.app'), { recursive: true });
    const yes = await run(command, ['vm', 'uninstall', '--no-backup'], 'team-harness\n');
    assert.equal(yes.code, 0, yes.out);
    assert.deepEqual([backups(), existsSync(join(dir, 'none')), existsSync(daemon())], [1, true, false]);
    assert.deepEqual([existsSync(root()), existsSync(command), readdirSync(join(dir, 'apps'))], [false, false, []]);
  });
});
