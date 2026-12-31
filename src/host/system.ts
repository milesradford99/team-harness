// Everything that differs between Mac, Windows and Linux (D-122). Linux is only there for tests and development. What
// needs an administrator on Windows is set up by install.ps1.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, totalmem, userInfo } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { tr } from '../lang/index.ts';
import { ROOT } from './home.ts';
import { APP, PACKAGE, SHORTCUT } from './package.ts';

const run = promisify(execFile);
/** Only tests set the variable. */
const system = process.env.TH_HOST_SYSTEM ?? process.platform;
const mac = system === 'darwin';
const windows = system === 'win32';

// What belongs to Windows wins over programs of the same name, such as the tar of Git, which takes C: for the name of a
// computer. Lima finds ssh and QEMU here too; its settings for ssh only fit the one it has found.
if (windows) {
  const { SystemRoot = 'C:\\Windows', ProgramFiles = 'C:\\Program Files', PATH = '' } = process.env;
  const system32 = join(SystemRoot, 'System32');
  process.env.PATH = [system32, join(system32, 'OpenSSH'), join(ProgramFiles, 'qemu'), PATH].join(delimiter);
}

/** What a command prints, also when it exits with an error; nothing if it does not run. */
const said = (cmd: string, args: string[], timeout = 10_000): Promise<string> =>
  run(cmd, args, { windowsHide: true, timeout }).then(
    (r) => r.stdout,
    (e: { stdout?: string }) => e.stdout ?? '',
  );

const works = (cmd: string, args: string[]): Promise<boolean> =>
  run(cmd, args, { windowsHide: true, timeout: 60_000 }).then(
    () => true,
    () => false,
  );

/** What a person repeats to try again. */
export const INSTALLER = PACKAGE ? tr`the installer` : windows ? 'install.ps1' : 'install.sh';

export function limactl(root = ROOT): string {
  const own = join(root, 'lima', 'bin', windows ? 'limactl.exe' : 'limactl');
  return existsSync(own) ? own : 'limactl';
}

/** The HTTP proxy in the output of `scutil --proxy`. */
export function macProxy(text: string): string | undefined {
  const of = (key: string) => new RegExp(`^\\s*${key} : (.+)$`, 'm').exec(text)?.[1]?.trim();
  for (const kind of ['HTTPS', 'HTTP'])
    if (of(`${kind}Enable`) === '1' && of(`${kind}Proxy`)) return `http://${of(`${kind}Proxy`)}:${of(`${kind}Port`)}`;
  return undefined;
}

/** The proxy in the output of `reg query` for the internet settings of Windows. */
export function windowsProxy(text: string): string | undefined {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/.test(text)) return undefined;
  const all = /ProxyServer\s+REG_SZ\s+(\S+)/.exec(text)?.[1];
  // Either one for everything, or a list such as http=127.0.0.1:7890;https=127.0.0.1:7890.
  const one = all?.includes('=') ? /(?:^|;)https?=([^;]+)/.exec(all)?.[1] : all;
  return one && `http://${one.replace(/^https?:\/\//, '')}`;
}

/** The proxy set in the system; environment variables win, as for Lima. */
export async function proxyEnv(): Promise<Record<string, string>> {
  const https = process.env.https_proxy || process.env.HTTPS_PROXY;
  const http = process.env.http_proxy || process.env.HTTP_PROXY;
  if (https || http) return { ...(https ? { HTTPS_PROXY: https } : {}), ...(http ? { HTTP_PROXY: http } : {}) };
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  const proxy = mac
    ? macProxy(await said('scutil', ['--proxy']))
    : windows
      ? windowsProxy(await said('reg', ['query', key]))
      : undefined;
  return proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy } : {};
}

/** url only works once, because it shows up in the list of processes. */
export function openBrowser(url: string) {
  const [cmd, ...args] = mac ? ['open'] : windows ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open'];
  const child = spawn(process.env.BROWSER || (cmd as string), process.env.BROWSER ? [url] : [...args, url], {
    stdio: 'ignore',
    detached: true,
  });
  child.on('error', () => {});
  child.unref();
}

/** The last line of `top -l 1 -pid <pid> -stats mem`, such as 4113M or 988M+, in bytes. */
export function topMemory(text: string): number | undefined {
  const [, n, unit] = /^([\d.]+)([BKMGT])[+-]?$/.exec(text.trim().split('\n').at(-1)?.trim() ?? '') ?? [];
  return n && unit ? Math.round(Number(n) * 1024 ** 'BKMGT'.indexOf(unit)) : undefined;
}

/** The last column of `tasklist /fo csv /nh`, such as "1,234,567 K" in the way of the country, in bytes. */
export function taskMemory(text: string): number | undefined {
  const kb = /^"qemu-system-.*,"([^"]*)"\s*$/m.exec(text)?.[1]?.replace(/\D/g, '');
  return kb ? Number(kb) * 1024 : undefined;
}

/**
 * What the virtual machine whose files are in dir occupies on this computer. macOS runs every virtual machine, also
 * those of other programs, in a process of the same name; ours is the one that has a file in dir open. The memory is
 * the one top shows: that of ps went beyond the limit of the virtual machine (measured on 2026-12-30).
 */
export async function memoryOf(dir: string): Promise<number | undefined> {
  if (windows) {
    const file = join(dir, 'qemu.pid');
    const pid = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    return pid ? taskMemory(await said('tasklist', ['/fi', `PID eq ${pid}`, '/fo', 'csv', '/nh'], 5000)) : undefined;
  }
  if (!mac) return undefined;
  const pids = [
    ...(await said('ps', ['-axo', 'pid=,comm='], 2000)).matchAll(
      /^\s*(\d+) .*com\.apple\.Virtualization\.VirtualMachine$/gm,
    ),
  ].map((m) => m[1]);
  if (!pids.length) return undefined;
  const [pid] = (await said('lsof', ['-a', '-t', '-p', pids.join(','), '+d', dir], 2000)).split('\n');
  return pid ? topMemory(await said('top', ['-l', '1', '-pid', pid, '-stats', 'mem'], 3000)) : undefined;
}

const LIMA = '2.3.2';
/** From the SHA256SUMS of that release. */
const SUMS = {
  windows: '8147b66dbfabe38bf05f2560eb5dcd7e842a5a2452949b593ab5cfdd1c030584',
  arm64: '40fcf4757d218735382c25ac69b82eb6cff87e85f55eb476352372080d92cf51',
  x86_64: 'ee8fdd7001c04ae27056b212cef451a5453fa9533858a2d74773dc8a179f9f6f',
};

export function limaFile() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const file = `lima-${LIMA}-${windows ? 'Windows-AMD64.zip' : `Darwin-${arch}.tar.gz`}`;
  const sha256 = SUMS[windows ? 'windows' : arch];
  return { url: `https://github.com/lima-vm/lima/releases/download/v${LIMA}/${file}`, sha256 };
}

/** Where Lima keeps what it has downloaded. */
export const limaCache = () =>
  join(windows ? (process.env.LOCALAPPDATA ?? '') : join(homedir(), 'Library/Caches'), 'lima/download/by-url-sha256');

/** Options for creating the virtual machine. */
export const VM_OPTIONS = windows ? ['--vm-type=qemu'] : [];

/**
 * A third of the memory of this computer, since what was used once is only given back by a restart; more than 6 GB is
 * not needed by a team's service, and with less than 2 GB an agent does not run. In GB.
 */
export function vmSize(total = totalmem(), cpus = availableParallelism()) {
  return { memory: Math.min(6, Math.max(2, Math.floor(total / 1024 ** 3 / 3))), cpus: Math.min(4, cpus) };
}

/** Puts the command into prefix/bin and returns its file. */
export function putCommand(prefix: string): string {
  const file = resolve(prefix, 'bin', windows ? 'team-harness.cmd' : 'team-harness');
  mkdirSync(dirname(file), { recursive: true });
  // It may be a link into something else, which is not to be written to.
  rmSync(file, { force: true });
  const parts = [process.execPath, '--disable-warning=ExperimentalWarning', join(ROOT, 'launch.ts')];
  if (windows) {
    // cmd reads the file in the encoding of the system, and the name of a person may have any characters.
    const [node, option, launch] = parts.map((p) => p.replace(homedir(), '%USERPROFILE%'));
    writeFileSync(file, `@echo off\r\nchcp 65001 >nul\r\n"${node}" ${option} "${launch}" %*\r\n`);
  } else {
    const [node, option, launch] = parts.map((s) => `'${s.replaceAll("'", `'\\''`)}'`);
    writeFileSync(file, `#!/bin/sh\nexec ${node} ${option} ${launch} "$@"\n`, { mode: 0o755 });
  }
  return file;
}

/** Deletes the program with the command that is running right now. */
export function removeProgram(command: string | undefined) {
  if (!windows) {
    if (command) rmSync(command, { force: true });
    return rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
  }
  // Windows does not delete a program that is running, so this waits until it has ended.
  const line = `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${ROOT}"${command ? ` & del /q "${command}"` : ''} & del /q "${SHORTCUT}"`;
  const how = { windowsVerbatimArguments: true, windowsHide: true, detached: true, cwd: homedir() };
  spawn('cmd', ['/d', '/s', '/c', `"${line}"`], { ...how, stdio: 'ignore' }).unref();
}

/** The scheduled task and the firewall rule on Windows. */
const TASK = 'TeamHarness';
const LABEL = 'com.team-harness.vm';
/** Only tests set the variable. */
const PLIST = join(process.env.TH_HOST_DAEMONS ?? '/Library/LaunchDaemons', `${LABEL}.plist`);

/** Runs commands as the administrator; the system asks for the password in this terminal. */
const asAdmin = (script: string, ...args: string[]): Promise<boolean> =>
  new Promise((done) => {
    const child = spawn('sudo', ['sh', '-c', script, 'sh', ...args], { stdio: 'inherit' });
    child.once('error', () => done(false));
    child.once('close', (code) => done(code === 0));
  });

/**
 * What macOS needs to know to run the program from when the computer is on, before anyone logs in. It starts it again
 * if it crashes, but not after `team-harness vm stop`; when the computer shuts down, the virtual machine gets time to
 * do the same. node: which one runs it.
 */
export function plist(root = ROOT, node = process.execPath): string {
  const text = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const { HOME = homedir(), TEAM_HARNESS_LANGUAGE = 'en' } = process.env;
  // Not that of this terminal: whenever it differs, the password would be asked for again. Git may be from Homebrew.
  const PATH = '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  const user = userInfo().username;
  const args = [node, '--disable-warning=ExperimentalWarning', join(root, 'launch.ts'), 'run'];
  const env = { HOME, USER: user, PATH, TEAM_HARNESS_LANGUAGE };
  const log = join(root, 'host.log');
  const string = (s: string) => `<string>${text(s)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${string(LABEL)}
<key>UserName</key>${string(user)}
<key>ProgramArguments</key><array>${args.map(string).join('')}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([k, v]) => `<key>${k}</key>${string(v)}`)
    .join('')}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>AbandonProcessGroup</key><true/>
<key>ProcessType</key><string>Interactive</string>
<key>ExitTimeOut</key><integer>90</integer>
<key>StandardOutPath</key>${string(log)}
<key>StandardErrorPath</key>${string(log)}
</dict></plist>
`;
}

/** Windows shows its own question; whether it was allowed can only be seen by what has changed. */
const asWindowsAdmin = (script: string) => {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const inner = `'-NoProfile -EncodedCommand ${encoded}'`;
  return said(
    'powershell',
    ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${inner}`],
    300_000,
  );
};

const hasTask = () => works('schtasks', ['/query', '/tn', TASK]);

/**
 * Whether what a person starts ends when they log out. Then the system has to start it, which it does in a session of
 * its own.
 */
export const ENDS_AT_LOGOUT = windows;

/** Has the system start the program now, if that is how it is set up and this account may do it. */
export const startBySystem = async () => windows && (await works('schtasks', ['/run', '/tn', TASK]));

/**
 * Has the system start the program with the computer, which also starts it now on a Mac. before: called if a person has
 * to enter a password. Returns whether it is set up; on Windows, install.ps1 has done that.
 */
export async function autostart(before: () => void, file = PLIST): Promise<boolean> {
  if (windows) return hasTask();
  if (!mac) return false;
  const wanted = plist();
  if (existsSync(file) && readFileSync(file, 'utf8') === wanted) return true;
  before();
  const next = join(ROOT, 'autostart.plist');
  writeFileSync(next, wanted);
  // Or the system would create it, for the administrator.
  writeFileSync(join(ROOT, 'host.log'), '', { flag: 'a' });
  // Removing the one from before takes a moment, during which it cannot be registered again.
  const script = `launchctl bootout "system/$1" 2>/dev/null
install -m 644 -o root -g wheel "$2" "$3" && launchctl enable "system/$1" || exit 1
for i in 1 2 3 4 5 6 7 8 9; do launchctl bootstrap system "$3" 2>/dev/null && exit; sleep 2; done
launchctl bootstrap system "$3"`;
  return asAdmin(script, LABEL, next, file);
}

/** Stops the program too, if the system of a Mac has started it. */
export async function noAutostart(before: () => void, file = PLIST): Promise<boolean> {
  if (windows) {
    if (!(await hasTask())) return true;
    before();
    await asWindowsAdmin(
      `Unregister-ScheduledTask ${TASK} -Confirm:$false; Remove-NetFirewallRule -Name ${TASK} -ErrorAction SilentlyContinue; Remove-Item "$env:ProgramFiles\\Team Harness" -Recurse -Force -ErrorAction SilentlyContinue`,
    );
    return !(await hasTask());
  }
  if (!mac || ![file, APP].some((f) => existsSync(f))) return true;
  before();
  return asAdmin('launchctl bootout "system/$1" 2>/dev/null; rm -rf "$2" "$3"', LABEL, file, APP);
}
