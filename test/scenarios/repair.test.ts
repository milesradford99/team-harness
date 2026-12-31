// Acceptance: when dependencies are missing or system settings are wrong, the program repairs itself, or one click on
// Repair does (D-82).
// - what needs no password is already repaired when the admin console opens; for the rest the system asks for the
//   password, and neither the page nor the command line touches it;
// - what runs depends only on what the check finds at that moment, not on what the page's request says (INV-12);
// - without admin rights, it gives a command for an administrator.
//
// The programs that install software and raise privileges are fake, so this machine is not touched. Runs only on Linux
// with apt; needs bubblewrap, socat, git and uidmap, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { BrainProcess, CLI, configure, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { Lab } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
let web: WebClient | undefined;

/**
 * A machine missing one program, ripgrep by default: it has only the commands in bin, and log records how each program
 * that raises privileges was called.
 */
class Machine {
  readonly dir = lab.dir('m-');
  readonly data = lab.dir('d-');
  readonly bin = join(this.dir, 'bin');
  readonly #log = join(this.dir, 'log');

  constructor(missing = 'rg') {
    for (const d of [this.bin, join(this.dir, 'home')]) mkdirSync(d);
    const hidden = new Set([missing, 'sudo', 'pkexec', 'loginctl', 'apt-get', 'npm', 'npx', 'pi', 'claude']);
    for (const d of [join(process.execPath, '..'), '/usr/local/bin', '/usr/bin', '/usr/sbin']) {
      for (const name of readdirSync(d)) {
        if (hidden.has(name) || existsSync(join(this.bin, name))) continue;
        try {
          symlinkSync(join(d, name), join(this.bin, name));
        } catch {}
      }
    }
    // What gets installed is an rg that can report its version.
    this.program(
      'apt-get',
      `case "$*" in *install*ripgrep*) printf '#!/bin/sh\\n' > ${this.bin}/rg; chmod +x ${this.bin}/rg;; esac`,
    );
  }

  program(name: string, body: string) {
    const file = join(this.bin, name);
    rmSync(file, { force: true }); // May be a link to the system's own, so it must not be written through
    writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> ${this.#log}\n${body}\n`);
    chmodSync(file, 0o755);
  }

  /**
   * sudo: with -n it does not ask and succeeds or not as free says; otherwise it asks for the password in the terminal.
   */
  sudo(free: boolean) {
    const ask = `printf 'Password: ' > /dev/tty; read -r p < /dev/tty; [ "$p" = right ] || exit 1; exec "$@"`;
    this.program('sudo', `if [ "$1" = -n ]; then shift; ${free ? 'exec "$@"' : 'exit 1'}; fi\n${ask}`);
  }

  get env(): Record<string, string> {
    return { PATH: this.bin, HOME: join(this.dir, 'home') };
  }

  get log(): string {
    return existsSync(this.#log) ? readFileSync(this.#log, 'utf8') : '';
  }

  get fixed(): boolean {
    return existsSync(join(this.bin, 'rg'));
  }

  open = async (env: Record<string, string> = {}) => {
    web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', this.data], {
      ...this.env,
      ...env,
    });
    return web;
  };

  command = (...words: string[]) =>
    BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...words, '--data-dir', this.data], this.env);
}

const DESKTOP = { DISPLAY: ':9' };
const skip = !existsSync('/usr/bin/apt-get') && '只在用 apt 的 Linux 上跑';

before(() => lab.start('git', 'newuidmap'));
afterEach(async () => {
  await web?.stop();
  web = undefined;
});
after(() => lab.close());

describe('one-click repair', { skip, timeout: 120_000 }, () => {
  it('with a desktop: one click makes the system ask for the password, and it returns to the same page when done; commands smuggled into the request do not run (INV-12)', async () => {
    const m = new Machine();
    m.program('pkexec', 'exec "$@"');
    const w = await m.open(DESKTOP);
    const page = text((await w.open('guide/machine')).body);
    assert.match(
      page,
      /运行环境未满足要求.*可以自动修复：安装 ripgrep。点击后，系统会弹出窗口要求输入密码。.*一键修复/,
    );
    assert.equal(m.log, '', 'no window before anyone clicks');
    const planted = `touch ${m.dir}/planted`;
    await w.press('repair', { mode: 'sandbox', script: planted, command: planted, what: planted });
    const done = await w.moved('repairing?from=guide%2Fmachine');
    assert.equal(done.at, 'guide/machine');
    assert.match(text(done.body), /已完成：安装 ripgrep。.*运行环境检查通过/);
    assert.equal(m.log.match(/^pkexec /gm)?.length, 1, 'asks for rights only once');
    assert.ok(!m.log.includes('planted') && !existsSync(join(m.dir, 'planted')));
  });

  it('the shared environment cannot be built: stops at the first step to repair it or to go on without on purpose, and carries on as usual once repaired', async () => {
    const m = new Machine('newuidmap');
    m.program('pkexec', 'exec "$@"');
    const w = await m.open(DESKTOP);
    const first = await w.open('');
    assert.equal(first.at, 'guide/machine');
    assert.match(text(first.body), /可以自动修复：安装 uidmap。.*一键修复.*无法使用共用环境.*暂时使用本机工具/);
    assert.doesNotMatch(text(first.body), /开始配置/);
    assert.equal((await w.open('guide/model')).at, 'guide/model', 'going on without is possible');
    assert.match(text((await w.press('recheck', {})).body), /仍有检查项未通过/);
    // Installed by the real apt-get it would be a link to the system's own.
    symlinkSync('/usr/bin/newuidmap', join(m.bin, 'newuidmap'));
    assert.match(text((await w.press('recheck', {})).body), /运行环境检查通过。/);
    const fixed = text((await w.open('guide/machine')).body);
    assert.match(fixed, /运行环境检查通过.*开始配置/);
    assert.doesNotMatch(fixed, /暂时使用本机工具/);
  });

  it('it cannot be repaired from here either: still stops at the first step instead of going on without a word', async () => {
    const m = new Machine('newuidmap');
    m.sudo(false);
    const w = await m.open();
    const first = await w.open('');
    assert.equal(first.at, 'guide/machine');
    assert.match(text(first.body), /需要管理员权限.*uidmap.*无法使用共用环境.*重新检查.*暂时使用本机工具/);
  });

  it('closing the password window: says it was cancelled, and the button is still there', async () => {
    const m = new Machine();
    m.program('pkexec', 'exit 126');
    const w = await m.open(DESKTOP);
    await w.open('guide/machine');
    await w.press('repair', { mode: 'sandbox' });
    const page = text((await w.moved('repairing?from=guide%2Fmachine')).body);
    assert.match(page, /已取消授权。.*一键修复/);
    assert.equal(m.fixed, false);
  });

  it('sudo without a password: already repaired when the admin console opens, no click needed', async () => {
    const m = new Machine();
    m.sudo(true);
    const w = await m.open();
    await until(() => m.fixed, 20_000, 'repairs itself');
    // It is installed, but the repair may not have finished: wait for that before looking at the page.
    const done = await w.moved('repairing?from=guide%2Fmachine');
    assert.match(text(done.body), /已完成：安装 ripgrep。.*运行环境检查通过/);
  });

  it('a password is needed but there is no desktop or terminal: does not ask, and gives a command for an administrator', async () => {
    const m = new Machine();
    m.sudo(false);
    const w = await m.open();
    const page = text((await w.open('guide/machine')).body);
    assert.match(page, /需要管理员权限.*sudo apt-get update && sudo apt-get install -y ripgrep/);
    assert.doesNotMatch(page, /一键修复/);
    assert.doesNotMatch(m.log, /^sudo (?!-n )/m, 'does not ask for a password where nobody is watching');
  });

  it('the repair did not help: says the problem is still there and does not run it again and again', async () => {
    const m = new Machine();
    m.program('pkexec', 'exec "$@"');
    m.program('apt-get', 'exit 0');
    const w = await m.open(DESKTOP);
    await w.open('guide/machine');
    await w.press('repair', { mode: 'sandbox' });
    const page = text((await w.moved('repairing?from=guide%2Fmachine')).body);
    assert.match(page, /问题仍然存在：安装 ripgrep/);
    assert.equal(m.log.match(/^pkexec /gm)?.length, 1);
  });
});

describe('doctor --fix', { skip, timeout: 120_000 }, () => {
  /** Runs in a real terminal and types the password when asked. */
  const inTerminal = (m: Machine, password: string) =>
    new Promise<{ status: number | null; out: string }>((resolve) => {
      const line = [process.execPath, ...NODE_ARGS, CLI, 'doctor', '--fix', '--data-dir', m.data].join(' ');
      const child = spawn('/usr/bin/script', ['-qec', line, '/dev/null'], {
        env: { ...m.env, TEAM_HARNESS_LANGUAGE: 'zh', SHELL: '/bin/sh' },
      });
      let out = '';
      let asked = false;
      child.stdout.on('data', (c) => {
        out += c;
        if (asked || !out.includes('Password: ')) return;
        asked = true;
        child.stdin.write(`${password}\n`);
      });
      child.on('close', (status) => resolve({ status, out }));
    });

  it('sudo asks once in the terminal, and the exit code is 0 after the repair, even before configuring, which the install script relies on', async () => {
    const m = new Machine();
    m.sudo(false);
    const { status, out } = await inTerminal(m, 'right');
    assert.equal(status, 0, out);
    assert.match(
      out,
      /需要管理员权限，请输入当前账号的系统密码：安装 ripgrep。[\s\S]*正在修复：安装 ripgrep[\s\S]*rg 已安装/,
    );
    assert.doesNotMatch(out, /尚未配置/);
  });

  it('a wrong password: says it did not get the rights, with an exit code other than 0', async () => {
    const m = new Machine();
    m.sudo(false);
    const { status, out } = await inTerminal(m, 'wrong');
    assert.equal(status, 1);
    assert.match(out, /未能全部修复：未取得管理员权限/);
  });

  it('the chosen agent is not installed: installs it for this account without admin rights; without --fix it only says that this can be done automatically', async () => {
    const m = new Machine();
    configure(m.data, { modelUrl: lab.modelUrl, agent: 'pi' });
    const pi = `#!/bin/sh\\necho 1.11.0\\n`;
    m.program(
      'npm',
      `case "$1" in prefix) echo /nowhere;; install) mkdir -p "$HOME/.local/bin"; printf '${pi}' > "$HOME/.local/bin/pi"; chmod +x "$HOME/.local/bin/pi";; esac`,
    );
    const before = await m.command('doctor');
    assert.match(before.stdout, /可以自动修复：安装 ripgrep。请运行 team-harness doctor --fix/);
    const { stdout, stderr } = await m.command('doctor', '--fix');
    assert.match(m.log, /^npm install -g .*--prefix \S+\/home\/\.local @earendil-works\/pi-coding-agent@/m);
    assert.match(stdout, /正在修复：安装 Pi/);
    assert.match(
      stderr,
      /需要管理员权限：安装 ripgrep。请在终端中运行：sudo apt-get update && sudo apt-get install -y ripgrep/,
    );
  });
});

it('a proxy set in the terminal is used automatically; when the outer process is killed, the inner one exits too (INV-09)', {
  skip,
  timeout: 60_000,
}, async () => {
  const m = new Machine();
  m.program('rg', '');
  const outer = BrainProcess.launch(process.execPath, [...NODE_ARGS, CLI, 'web', '--data-dir', m.data], {
    ...m.env,
    BROWSER: 'true',
    HTTPS_PROXY: 'http://127.0.0.1:9',
  });
  await outer.waitFor(/http:\/\/127\.0\.0\.1:\d+/);
  // The self-check is starting another program: for a moment its command line is the same as its parent's, so wait
  // until it changes.
  const inside = () => processesWith(m.data).filter((pid) => pid !== outer.pid);
  await until(() => inside().length === 1, 3000, 'only one inside');
  const env = readFileSync(`/proc/${inside()[0]}/environ`, 'utf8').split('\0');
  assert.ok(env.includes('NODE_USE_ENV_PROXY=1') && env.includes('NO_PROXY=localhost,127.0.0.1,::1'), env.join('\n'));
  outer.kill('SIGKILL');
  await until(() => processesWith(m.data).length === 0, 3000, 'the ones inside exit');
});

it('the install script: downloads Node.js when there is none, and does not use it when it does not match the official checksum', {
  skip,
  timeout: 60_000,
}, async () => {
  const m = new Machine();
  const node = join(m.dir, 'home/.local/share/team-harness/node');
  for (const f of ['node', 'npm']) rmSync(join(m.bin, f), { force: true });
  // The fake Node.js can only report its version, so the script stops at the install step.
  const pack = `cd ${m.dir} && mkdir -p n/bin && printf '#!/bin/sh\\necho 24.9.0\\n' | tee n/bin/node > n/bin/npm && chmod +x n/bin/* && tar -czf n.tgz n`;
  execFileSync('/bin/sh', ['-c', pack]);
  const names = ['x64', 'arm64'].map((a) => `$SUM  node-v24.9.0-linux-${a}.tar.gz`).join('\n');
  const serve = (sum: string) =>
    m.program('curl', `SUM=${sum}; case "$4" in *SHASUMS*) echo "${names}" > "$6";; *) cp ${m.dir}/n.tgz "$6";; esac`);
  const install = () => BrainProcess.command('/bin/bash', [join(import.meta.dirname, '../../install.sh')], m.env);

  serve('0'.repeat(64));
  const bad = await install();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /无法下载 Node\.js：文件校验未通过/);
  assert.equal(existsSync(node), false);

  serve(
    createHash('sha256')
      .update(readFileSync(join(m.dir, 'n.tgz')))
      .digest('hex'),
  );
  assert.match((await install()).stdout, /正在下载 Node\.js 24，仅供 Team Harness 使用\n.*Node\.js 24\.9\.0/);
  assert.equal(existsSync(join(node, 'bin/node')), true);
});
