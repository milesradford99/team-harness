// Installing on Windows (D-122), with the programs of Windows faked. install.ps1 only runs on Windows; here its text is
// compared with what the rest relies on, and what it starts runs as it is.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { configure } from '../../test/support/brain.ts';
import { fakeMac } from '../../test/support/fake-mac.ts';
import { testPort } from '../../test/support/ports.ts';
import { ask } from './control.ts';
import { APP, SHORTCUT } from './package.ts';
import { plist, taskMemory } from './system.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const text = (file: string) => readFileSync(join(REPO, file), 'utf8');

it('reads the memory of the virtual machine in the way of every country, and not that of another program', () => {
  const row = (name: string, kb: string) => `"${name}","4242","Services","0","${kb}"\r\n`;
  const seen = ['1,234,567 K', '1.234.567 K', '1\u202f234\u202f567 Ko'].map((kb) =>
    taskMemory(row('qemu-system-x86_64.exe', kb)),
  );
  assert.deepEqual(seen, Array(3).fill(1234567 * 1024));
  // Windows gives the number of a process that has ended to another one.
  assert.equal(taskMemory(row('notepad.exe', '9,999 K')), undefined);
  assert.equal(taskMemory('INFO: No tasks are running which match the specified criteria.\r\n'), undefined);
});

describe('install.ps1', () => {
  const script = text('install.ps1');
  const line = (from: string, pattern: RegExp) => pattern.exec(text(from))?.[1];

  it('can be read by the PowerShell of Windows, with its Chinese text', () => {
    assert.equal(script[0], '\uFEFF');
    assert.match(text('.gitattributes'), /^\* -text$/m, 'and bash in the virtual machine can read the rest');
  });

  it('agrees with install.sh and the program about Node.js, names and networks', () => {
    assert.equal(line('install.ps1', /^\$NodeOk = '(.*)'$/m), line('install.sh', /^NODE_OK="(.*)"$/m));
    assert.equal(line('install.ps1', /^\$NodeLine = '(.*)'$/m), line('install.sh', /^NODE_LINE="(.*)"$/m));
    assert.equal(line('install.ps1', /^\$Name = '(\w+)'/m), line('src/host/system.ts', /^const TASK = '(\w+)';$/m));
    const dir = /^\$Protected = "(.*?)"/m.exec(script)?.[1];
    assert.ok(dir && text('src/host/system.ts').replaceAll('\\\\', '\\').includes(`Remove-Item "${dir}" -Recurse`));
    const source = /^\$LimitedSource = "\$PSScriptRoot\\(.*)"$/m.exec(script)?.[1];
    assert.ok(source && existsSync(join(REPO, source.replaceAll('\\', '/'))));
    const open = /RemoteAddress = (.*)$/m.exec(script)?.[1]?.replaceAll("'", '').split(', ');
    const inside = [...text('src/host/network.ts').matchAll(/(?:\[|addSubnet\()'([\d.a-f:]+)', (\d+)/g)]
      .map(([, net, bits]) => `${net}/${bits}`)
      .filter((n) => !n.startsWith('127.'));
    assert.ok(inside.length > 4);
    assert.deepEqual(open, inside);
  });
});

it('the packages (D-126) put things where the program looks for them when it uninstalls', () => {
  const setup = text('scripts/package/windows/setup.iss');
  assert.ok(SHORTCUT.endsWith(`\\${/^Name: "\{userprograms\}\\(.*?)"/m.exec(setup)?.[1]}.lnk`));
  const mac = text('scripts/package/mac/scripts/postinstall');
  assert.ok(mac.includes(`cp -R "\${from}/app" "${APP}"`));
  const label = /<key>Label<\/key><string>(.*?)</.exec(plist())?.[1];
  assert.ok(mac.includes(` /Library/LaunchDaemons/${label}.plist\n`));
  for (const f of ['setup.iss', 'zh.isl', 'setup.ps1'])
    assert.equal(text(`scripts/package/windows/${f}`)[0], '\uFEFF', 'Windows reads its Chinese');
});

describe('installing on Windows', { timeout: 120_000 }, () => {
  let dir = '';
  let env: NodeJS.ProcessEnv = {};
  const root = () => join(dir, 'home/.team-harness-vm');
  const read = (file: string) => readFileSync(join(dir, file), 'utf8');
  const calls = (what: string) =>
    read('calls')
      .split('\n')
      .filter((l) => l.includes(what));
  const node = (args: string[], input = '') =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env, cwd: dir });
      let out = '';
      for (const s of [p.stdout, p.stderr])
        s.on('data', (b) => {
          out += b;
        });
      p.stdin.on('error', () => {});
      p.stdin.end(input);
      p.on('close', (code) => done({ code, out }));
    });
  const install = () => node([join(dir, 'clone/src/host/install.ts'), join(dir, 'home/.local')]);
  const command = (words: string[], input?: string) => node([join(root(), 'launch.ts'), ...words], input);
  const cmd = () => join(dir, 'home/.local/bin/team-harness.cmd');

  before(() => {
    dir = mkdtempSync(join(homedir(), '.th-windows-'));
    for (const d of ['home', 'data', 'clone/src/lang/zh', 'Windows/System32'])
      mkdirSync(join(dir, d), { recursive: true });
    const program = fakeMac(dir, root(), join(dir, 'data'));
    configure(join(dir, 'data'), { modelUrl: 'http://127.0.0.1:9' });
    for (const f of ['none', 'task']) writeFileSync(join(dir, f), '');
    for (const f of ['install.sh', 'src/host', 'src/lang/index.ts', 'src/lang/text.ts', 'src/lang/zh/host.json'])
      cpSync(join(REPO, f), join(dir, 'clone', f), { recursive: true });
    program(
      'reg',
      `printf '    ProxyEnable    REG_DWORD    0x1\\r\\n    ProxyServer    REG_SZ    127.0.0.1:7890\\r\\n'`,
    );
    program(
      'tasklist',
      `[ "$2" = 'PID eq 4242' ] && printf '"qemu-system-x86_64.exe","4242","Services","0","2,097,152 K"\\r\\n'`,
    );
    program(
      'curl',
      `echo "curl $* via $HTTPS_PROXY" >> ${dir}/calls; while [ "$1" != -o ]; do shift; done; echo wrong > "$2"`,
    );
    program(
      'schtasks',
      `echo "schtasks $*" >> ${dir}/calls; [ -e ${dir}/task ] || exit 1
[ "$1" = /run ] && [ ! -e ${dir}/stuck ] || exit 0
setsid '${process.execPath}' --disable-warning=ExperimentalWarning ${root()}/launch.ts run >> ${dir}/log 2>&1 &`,
    );
    // Asks the person, and then does what it was told to.
    program(
      'powershell',
      `[ ! -e ${dir}/refused ] || exit 0
[[ "$*" =~ -Verb\\ RunAs.*-EncodedCommand\\ ([^\\']+) ]] || exit 1
said=$(base64 -d <<< "\${BASH_REMATCH[1]}" | iconv -f UTF-16LE); echo "admin $said" >> ${dir}/calls
[[ "$said" != Unregister-ScheduledTask\\ TeamHarness* ]] || rm ${dir}/task`,
    );
    program(
      'cmd',
      `echo "cmd $*" >> ${dir}/calls
[[ "$*" =~ rmdir\\ /s\\ /q\\ \\"([^\\"]+)\\"\\ \\&\\ del\\ /q\\ \\"([^\\"]+)\\" ]] && rm -rf "\${BASH_REMATCH[@]:1}"`,
    );
    // The tar of Git comes first in PATH, and that of Windows is to be used.
    program('tar', 'echo "Cannot connect to C: resolve failed" >&2; exit 128');
    symlinkSync(execFileSync('which', ['tar'], { encoding: 'utf8' }).trim(), join(dir, 'Windows/System32/tar'));
    env = {
      HOME: join(dir, 'home'),
      USER: process.env.USER,
      TEAM_HARNESS_LANGUAGE: 'zh',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      SystemRoot: join(dir, 'Windows'),
      LOCALAPPDATA: join(dir, 'home/AppData/Local'),
      TH_OUTSIDE: join(dir, 'inside/outside.json'),
      TH_HOST_SYSTEM: 'win32',
      TH_HOST_LOOK_MS: '100',
      TH_HOST_PROXY_PORT: String(testPort()),
    };
  });
  after(async () => {
    await ask('stop', root());
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('downloads Lima for Windows through the proxy of the system, refuses another file, and names install.ps1', async () => {
    const { code, out } = await install();
    assert.deepEqual([code, /Lima 的校验值不对[\s\S]*再次运行 install\.ps1/.test(out)], [1, true], out);
    assert.match(calls('curl')[0] ?? '', /lima-2\.3\.2-Windows-AMD64\.zip via http:\/\/127\.0\.0\.1:7890$/);
  });

  it('creates the virtual machine with QEMU and hands it over to the system, which goes on when the person logs out', async () => {
    mkdirSync(join(root(), 'lima/bin'), { recursive: true });
    symlinkSync(join(dir, 'bin/limactl'), join(root(), 'lima/bin/limactl.exe'));
    const { code, out } = await install();
    assert.equal(code, 0, out);
    assert.match(calls('--name=th')[0] ?? '', /^start .* --vm-type=qemu --memory=[2-6] /);
    assert.equal(calls('systemctl poweroff').length, 1, 'what this person had started is shut down');
    assert.equal(calls('schtasks /run /tn TeamHarness').length, 1);
    assert.ok((await ask('status', root()))?.service, 'started by the system');
    assert.ok(read('arrived').split('\n').includes('install.sh'));
  });

  it('the command finds the program whatever the name of the person is', () => {
    const [off, encoding, line, ...more] = readFileSync(cmd(), 'utf8').split('\r\n');
    assert.deepEqual([off, encoding, more], ['@echo off', 'chcp 65001 >nul', ['']]);
    assert.ok(line?.endsWith('"%USERPROFILE%/.team-harness-vm/launch.ts" %*'), line);
  });

  it('shows how much memory the virtual machine takes', async () => {
    mkdirSync(join(root(), 'vm/th'), { recursive: true });
    writeFileSync(join(root(), 'vm/th/qemu.pid'), '4242\r\n');
    assert.match((await command(['vm'])).out, /占用这台电脑的内存：2\.0 GB/);
  });

  it('running it again changes the program without stopping the virtual machine', async () => {
    writeFileSync(join(dir, 'clone/src/host/new.ts'), '// new\n');
    const { code, out } = await install();
    assert.equal(code, 0, out);
    assert.equal((await ask('status', root()))?.version, readFileSync(join(root(), 'current'), 'utf8'));
    assert.deepEqual([calls('systemctl poweroff').length, calls('schtasks /run').length], [1, 1]);
  });

  it('starts by itself when the system says it has started it, but nothing runs', async () => {
    assert.match((await command(['vm', 'stop'])).out, /已停止/);
    writeFileSync(join(dir, 'stuck'), '');
    env.TH_HOST_TRUST_MS = '500';
    assert.match((await command(['vm', 'start'])).out, /已连接/);
    delete env.TH_HOST_TRUST_MS;
    rmSync(join(dir, 'stuck'));
  });

  it('without the scheduled task it runs until the person logs out, and says so', async () => {
    assert.match((await command(['vm', 'stop'])).out, /已停止/);
    rmSync(join(dir, 'task'));
    const { code, out } = await install();
    assert.deepEqual([code, /电脑重启后不会自动启动.*install\.ps1/.test(out)], [0, true], out);
    assert.ok((await ask('status', root()))?.service);
    writeFileSync(join(dir, 'task'), '');
  });

  it('uninstalls everything, also the program that is running; nothing if the person does not allow it', async () => {
    writeFileSync(join(dir, 'refused'), '');
    const no = await command(['vm', 'uninstall', '--no-backup'], 'team-harness\n');
    assert.deepEqual([no.code, /未能取消开机自动启动，没有删除任何内容/.test(no.out)], [1, true], no.out);
    assert.ok(existsSync(join(dir, 'on')));
    rmSync(join(dir, 'refused'));
    const images = join(dir, 'home/AppData/Local/lima/download/by-url-sha256');
    // The names Lima gives to the images in vm.yaml, and one of another program.
    for (const name of ['other', ...sums()]) mkdirSync(join(images, name), { recursive: true });
    const yes = await command(['vm', 'uninstall', '--no-backup'], 'team-harness\n');
    assert.equal(yes.code, 0, yes.out);
    for (let n = 0; n < 50 && existsSync(root()); n++) await delay(100);
    assert.deepEqual([existsSync(root()), existsSync(cmd()), existsSync(join(dir, 'task'))], [false, false, false]);
    assert.match(calls('admin')[0] ?? '', /Remove-NetFirewallRule -Name TeamHarness/);
    assert.deepEqual(readdirSync(images), ['other']);
  });
});

const sums = () =>
  [...text('src/host/vm.yaml').matchAll(/^- location: (\S+)$/gm)].map(
    ([, url = '']) => execFileSync('sha256sum', { input: url, encoding: 'utf8' }).split(' ')[0] ?? '',
  );
