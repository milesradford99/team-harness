// The program around the virtual machine (D-122) as it really runs, with a stand-in for Lima and ssh: "in the virtual
// machine" means on this machine, with the service's own `team-harness outside`. The repository it updates from is real.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { configure } from '../../test/support/brain.ts';
import { fakeMac } from '../../test/support/fake-mac.ts';
import { testPort } from '../../test/support/ports.ts';
import { ask } from './control.ts';
import { network } from './network.ts';
import { allowed } from './relay.ts';
import { macProxy, topMemory, windowsProxy } from './system.ts';
import { takeOut } from './terminal.ts';
import { install, use } from './versions.ts';
import { preparation, withProxy } from './vm.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const PROXY = String(testPort());
const LAN = network().inside.find((a) => a.includes('.')) ?? '';

describe('INV-18, INV-20: which ports the service can have opened', () => {
  const own = ['10.1.1.5'];
  const ports = (asked: unknown) => allowed(asked, own).map((o) => `${o.address}:${o.port}`);
  it('only on internal addresses this computer has now', () => {
    const at = (address: string) => ({ address, port: 7443 });
    const asked = ['10.1.1.5', '10.1.1.6', '0.0.0.0', '::', '127.0.0.1', '8.8.8.8', '', 'localhost'].map(at);
    assert.deepEqual(ports(asked), ['10.1.1.5:7443']);
    assert.deepEqual(allowed([at('8.8.8.8')], ['8.8.8.8']), [], 'a public address of its own');
  });
  it('never the admin console, a system port or nonsense, and not without end', () => {
    const on = (port: unknown) => ({ address: '10.1.1.5', port });
    assert.deepEqual(ports([17788, 22, 80, 0, -1, 65536, 7443.5, '7443', null, 7443, 7443].map(on)), ['10.1.1.5:7443']);
    for (const odd of [undefined, null, 'x', {}, [null, 1, 'x']]) assert.deepEqual(ports(odd), []);
    assert.equal(ports(Array.from({ length: 500 }, (_, i) => on(2000 + i))).length, 50);
  });
});

it('reads the proxy set in macOS and Windows', () => {
  const mac = (on: number) =>
    `<dictionary> {\n  HTTPEnable : ${on}\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : ${on}\n  HTTPSPort : 7891\n  HTTPSProxy : 127.0.0.1\n}`;
  assert.deepEqual([macProxy(mac(1)), macProxy(mac(0))], ['http://127.0.0.1:7891', undefined]);
  const win = (on: number, at: string) =>
    `    ProxyEnable    REG_DWORD    0x${on}\r\n    ProxyServer    REG_SZ    ${at}\r\n`;
  assert.equal(windowsProxy(win(1, '127.0.0.1:7890')), 'http://127.0.0.1:7890');
  assert.equal(windowsProxy(win(1, 'http=127.0.0.1:1;https=127.0.0.1:2')), 'http://127.0.0.1:1');
  assert.equal(windowsProxy(win(0, '127.0.0.1:7890')), undefined);
});

it('reads the memory top shows, in every unit', () => {
  const seen = ['MEM\n4113M', 'x\nMEM \n988M+ \n', '4.5G', '512K-', 'MEM', ''].map(topMemory);
  assert.deepEqual(seen, [4113 * 2 ** 20, 988 * 2 ** 20, 4.5 * 2 ** 30, 512 * 1024, undefined, undefined]);
});

it('takes the address to open out of what a command prints, however it is cut, and shows a question at once', () => {
  const said = 'hello\r\nTH_OPEN http://127.0.0.1:17788/x\r\nThe end\r\nName? ';
  for (let size = 1; size < said.length; size++) {
    let shown = '';
    const opened: string[] = [];
    const read = takeOut(
      (t) => {
        shown += t;
      },
      (u) => opened.push(u),
    );
    for (let i = 0; i < said.length; i += size) read(said.slice(i, i + size));
    assert.deepEqual(
      [shown, opened],
      ['hello\r\nThe end\r\nName? ', ['http://127.0.0.1:17788/x']],
      `${size} at a time`,
    );
  }
});

it('INV-18: opens nothing but the admin console, whatever the virtual machine says', () => {
  const opened: string[] = [];
  const read = takeOut(
    () => {},
    (u) => opened.push(u),
  );
  const bad = ['file:///Applications/Calculator.app', '/etc/hosts', '-a Calculator', 'http://127.0.0.1:177880/', 'x:y'];
  for (const url of [...bad, 'http://127.0.0.1:17788@example.com/', 'https://example.com/']) read(`TH_OPEN ${url}\n`);
  assert.deepEqual(opened, []);
});

describe('running', { skip: !LAN, timeout: 120_000 }, () => {
  let dir = '';
  let env: NodeJS.ProcessEnv = {};
  let host: ChildProcess;
  let log = '';
  const root = () => join(dir, 'host');
  const dataDir = () => join(dir, 'data');
  const upstream = () => join(dir, 'upstream');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', upstream(), '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  const calls = (what: string) =>
    readFileSync(join(dir, 'calls'), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith(what)).length;
  const current = () => readFileSync(join(root(), 'current'), 'utf8');
  const until = async (what: string, look: () => unknown, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await delay(100)) if (await look()) return;
    assert.fail(`did not happen: ${what}\n${log}`);
  };
  /** A change upstream in the program outside. */
  const change = (file: string, edit: (text: string) => string) => {
    const at = join(upstream(), 'src/host', file);
    writeFileSync(at, edit(readFileSync(at, 'utf8')));
    git('commit', '-qam', 'change');
  };
  /** What an update of the service does first. */
  const update = () => {
    const call = `import { updateOutside } from '${REPO}/src/brain/outside.ts'; await updateOutside('${dataDir()}', undefined, 30000).catch((e) => { console.log(e.message); });`;
    const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', call];
    return new Promise<string>((done) => {
      const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      p.stdout.on('data', (b) => {
        out += b;
      });
      p.on('close', () => done(out.trim()));
    });
  };
  const command = (...words: string[]) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const p = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', join(root(), 'launch.ts'), ...words],
        {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let out = '';
      for (const s of [p.stdout, p.stderr])
        s.on('data', (b) => {
          out += b;
        });
      p.on('close', (code) => done({ code, out }));
    });

  before(async () => {
    dir = mkdtempSync(join(homedir(), '.th-host-'));
    for (const d of ['bin', 'host', 'data', 'upstream/src/lang/zh', 'inside'])
      mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'calls'), '');
    for (const f of ['src/host', 'src/lang/index.ts', 'src/lang/text.ts', 'src/lang/zh/host.json'])
      cpSync(join(REPO, f), join(upstream(), f), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', upstream()]);
    git('add', '.');
    git('commit', '-qm', 'first');
    env = {
      HOME: homedir(),
      USER: process.env.USER,
      TEAM_HARNESS_LANGUAGE: 'zh',
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? join(dir, 'compiled'),
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      TH_OUTSIDE: join(dir, 'inside/outside.json'),
      TH_HOST_LOOK_MS: '100',
      TH_HOST_TRIAL_MS: '4000',
      TH_HOST_IDLE_MS: '500',
      TH_HOST_SYSTEM: 'darwin',
      TH_HOST_PROXY_PORT: PROXY,
    };
    // Off at first, as after the computer was turned on.
    fakeMac(dir, root(), dataDir());
    configure(dataDir(), { modelUrl: 'http://127.0.0.1:9' });
    execFileSync('git', ['init', '-q', '--bare', join(root(), 'source.git')]);
    execFileSync('git', ['-C', join(root(), 'source.git'), 'remote', 'add', 'origin', `file://${upstream()}`]);
    use(install(upstream(), root()), root());
    writeFileSync(join(root(), 'command'), 'team-harness');
    copyFileSync(join(REPO, 'src/host/launch.ts'), join(root(), 'launch.ts'));
    host = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(root(), 'launch.ts'), 'run'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const s of [host.stdout, host.stderr])
      s?.on('data', (b) => {
        log += b;
      });
    await until('reached the service', async () => (await ask('status', root()))?.service);
  });
  after(async () => {
    await ask('stop', root());
    await delay(500);
    host?.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts the virtual machine and tells it the addresses: internal ones for people, all for the firewall', () => {
    assert.equal(calls('start'), 1);
    const told = JSON.parse(readFileSync(join(dir, 'inside/outside.json'), 'utf8'));
    assert.deepEqual(told, { addresses: network().inside, loopback: '192.168.5.2' });
    const fence = readFileSync(join(dir, 'inside/fence'), 'utf8')
      .trim()
      .split(/[|,] ?/)
      .filter(Boolean);
    assert.deepEqual(fence.sort(), network().all);
  });

  it('prepares the system with the script of this version, whichever the virtual machine was created with', () => {
    assert.equal(
      readFileSync(join(dir, 'inside/prepared'), 'utf8'),
      withProxy().replaceAll('17786', PROXY) + preparation(),
    );
    assert.match(preparation(), /^#!\/bin\/bash\nset -euo pipefail\n[\s\S]*\ntouch \/var\/lib\/team-harness-ready\n$/);
  });

  it('opens a port on the internal address when the service needs it, and closes it afterwards', async () => {
    const port = testPort();
    const page = createServer((_, r) => r.end('inside')).listen(port, '127.0.0.1');
    const seen = () =>
      fetch(`http://${LAN}:${port}/`, { headers: { connection: 'close' } }).then(
        (r) => r.text(),
        () => '',
      );
    assert.equal(await seen(), '');
    configure(dataDir(), { modelUrl: 'http://127.0.0.1:9', taskPage: { listen: LAN, port } });
    await until('open', async () => (await seen()) === 'inside');
    assert.match((await command('vm')).out, new RegExp(`正在运行[\\s\\S]*已连接[\\s\\S]*${LAN}:${port}\n`));
    configure(dataDir(), { modelUrl: 'http://127.0.0.1:9' });
    await until('closed', async () => (await seen()) === '');
    page.close();
  });

  it('a second one leaves at once', async () => {
    const { code, out } = await command('run');
    assert.deepEqual([code, /已经在运行/.test(out)], [0, true]);
  });

  it('sends files for backups and passes other commands on with their exit code', async () => {
    const to = join(dir, 'disk');
    assert.match((await command('backup', to)).out, /目录 .*disk 不存在/);
    mkdirSync(to);
    const { code, out } = await command('backup', to);
    const [file = ''] = readdirSync(to);
    assert.deepEqual([code, readdirSync(to).length], [0, 1], out);
    assert.ok(out.includes(join(to, file)), out);
    assert.match(execFileSync('tar', ['-tzf', join(to, file)], { encoding: 'utf8' }), /brain\.db/);
    assert.match(
      (await command('restore', join(to, file))).out,
      /已有数据|已包含数据/,
      'the command inside had the file',
    );
    assert.deepEqual(
      readdirSync(join(dir, 'inside')).filter((f) => f.startsWith('.transfer')),
      [],
      'nothing is left',
    );
    assert.equal((await command('nonsense')).code, 2);
  });

  it('an update changes the program outside first, without stopping the virtual machine; nothing new is no change', async () => {
    const first = current();
    assert.equal(await update(), '');
    assert.equal(current(), first);
    change('relay.ts', (t) => `${t}\n// a change\n`);
    assert.equal(await update(), '');
    assert.notEqual(current(), first);
    assert.deepEqual([calls('start'), existsSync(join(root(), 'previous'))], [1, false]);
    assert.ok((await ask('status', root()))?.service);
  });

  for (const [how, bad] of [
    ['crashes', "throw new Error('broken');"],
    ['never reaches the service', 'setInterval(() => {}, 1000); await new Promise(() => {});'],
  ] as const)
    it(`a new version that ${how} is replaced by the one before and removed, and the update fails`, async () => {
      const good = current();
      const at = join(upstream(), 'src/host/main.ts');
      const main = readFileSync(at, 'utf8');
      change('main.ts', () => `${bad}\nexport {};\n`);
      assert.match(await update(), /没有连上服务，已恢复原来的版本/);
      assert.equal(current(), good);
      const left = readdirSync(join(root(), 'versions')).map((v) =>
        readFileSync(join(root(), 'versions', v, 'src/host/main.ts'), 'utf8'),
      );
      assert.ok(left.every((t) => t === main));
      change('main.ts', () => main);
      assert.equal(calls('start'), 1);
    });

  it('a repository that cannot be reached fails the update and changes nothing', async () => {
    const now = current();
    const origin = (to: string) =>
      execFileSync('git', ['-C', join(root(), 'source.git'), 'remote', 'set-url', 'origin', to]);
    origin(`file://${dir}/none`);
    assert.match(await update(), /电脑上的程序未能更新：这台电脑无法获取新版本/);
    assert.equal(current(), now);
    origin(`file://${upstream()}`);
  });

  it('installed from a package, it updates without git, and names what cannot be downloaded', async () => {
    const now = current();
    const archive = join(dir, 'web/archive');
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(root(), 'source'), `file://${dir}/web`);
    renameSync(join(root(), 'source.git'), join(dir, 'source.git'));
    assert.match(await update(), /电脑上的程序未能更新：这台电脑无法获取新版本/);
    change('relay.ts', (t) => `${t}\n// another change\n`);
    // As GitHub packs it: everything in one directory.
    git('archive', '--prefix=team-harness-abc/', '-o', join(archive, 'HEAD.tar.gz'), 'main');
    assert.equal(await update(), '');
    assert.notEqual(current(), now);
    renameSync(join(dir, 'source.git'), join(root(), 'source.git'));
    rmSync(join(root(), 'source'));
  });

  it('with a new protocol it waits for the service to be updated; when the service goes back, so does it', async () => {
    const old = current();
    change('protocol.ts', (t) => t.replace(/PROTOCOL = \d+/, 'PROTOCOL = 99'));
    assert.equal(await update(), '');
    const next = current();
    assert.notEqual(next, old);
    await delay(2500);
    assert.equal(current(), next, 'the service still speaks the old one, because its own update has only begun');
    // As if the service had been updated, and then rolled back.
    writeFileSync(join(root(), 'met'), next);
    configure(dataDir(), { modelUrl: 'http://127.0.0.1:9', taskPage: { listen: '127.0.0.1', port: 7443 } });
    await until('back', () => current() === old, 30_000);
  });

  it('stops by having the system inside shut down, also while it is switching to another version', async () => {
    await until('settled', async () => (await ask('status', root()))?.service);
    await ask('switch', root());
    await ask('stop', root());
    await until('gone', () => host.exitCode === 0);
    assert.deepEqual([existsSync(join(dir, 'on')), calls('stop'), calls('start')], [false, 0, 1]);
    assert.match((await command('vm')).out, /没有在运行/);
    assert.match((await command('usage')).out, /虚拟机没有在运行/);
  });

  it('starts and stops with the command', async () => {
    assert.match((await command('vm', 'start')).out, /正在运行[\s\S]*已连接/);
    assert.match((await command('vm', 'stop')).out, /已停止/);
    assert.deepEqual([existsSync(join(dir, 'on')), calls('start')], [false, 2]);
  });

  /** Long enough for a restart, if there was going to be one. */
  const goesOn = async (why: string) => {
    const [starts, looks] = [calls('start'), calls('list')];
    await until('looked twice', () => calls('list') > looks + 1);
    assert.equal(calls('start'), starts, why);
  };

  /** Someone using a command that takes a while. */
  const someone = () =>
    spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(root(), 'launch.ts'), 'wait'], {
      env,
      stdio: 'ignore',
    });

  it('does not restart the virtual machine for its memory while a task is waiting', async () => {
    writeFileSync(join(dir, 'memory'), '4113M');
    const db = new DatabaseSync(join(dataDir(), 'brain.db'));
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`INSERT INTO topics (thread_key, session_key) VALUES ('t', 't');
      INSERT INTO turns (thread_key, message_id, thread_json, commander_json, prompt, status) VALUES ('t', 'm', '{}', '{}', '', 'pending')`);
    // The proxy of the terminal is only for this command: the last test switches that of the computer.
    env.HTTPS_PROXY = 'http://127.0.0.1:1';
    const { out } = await command('vm', 'start');
    delete env.HTTPS_PROXY;
    assert.match(out, /占用这台电脑的内存：4\.0 GB/);
    db.close();
    await goesOn('a task is waiting');
  });

  it('nor while someone is using a command, or when there is little to gain', async () => {
    const used = someone();
    await delay(700);
    const db = new DatabaseSync(join(dataDir(), 'brain.db'));
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`UPDATE turns SET status = 'done'`);
    db.close();
    await delay(1200);
    await goesOn('someone is using a command');
    writeFileSync(join(dir, 'memory'), '2900M');
    used.kill('SIGKILL');
    await goesOn('there is little to gain');
  });

  it('restarts it when nothing goes on, but not over and over', async () => {
    const starts = calls('start');
    writeFileSync(join(dir, 'memory'), '4113M');
    await until('restarted', () => calls('start') === starts + 1);
    await until('is back', async () => (await ask('status', root()))?.service);
    await delay(700);
    await goesOn('it was restarted just now');
  });

  it('the proxy set on the computer is used from the next connection on, and nothing in the virtual machine starts again', async () => {
    const before = [calls('start'), readFileSync(join(dir, 'calls'), 'utf8').split(' bash -s').length];
    const asked: string[] = [];
    const vpn = createServer().on('connect', (q, s) => {
      asked.push(String(q.url));
      // Switched off, it often keeps its connections open.
      s.on('error', () => {}).write('HTTP/1.1 200 OK\r\n\r\n');
    });
    const port = testPort();
    vpn.listen(port, '127.0.0.1');
    const status = () =>
      new Promise<number | undefined>((done) => {
        const q = request({ host: '127.0.0.1', port: PROXY, method: 'CONNECT', path: `${LAN}.nowhere.invalid:443` });
        q.once('connect', (r, s) => {
          s.destroy();
          done(r.statusCode);
        });
        q.once('error', () => done(undefined)).end();
      });
    assert.equal(await status(), 502, 'directly, and there is no such name');
    writeFileSync(join(dir, 'proxy'), `HTTPSEnable : 1\nHTTPSProxy : 127.0.0.1\nHTTPSPort : ${port}\n`);
    await until('switched on', async () => (await status()) === 200, 3000);
    assert.equal(asked[0], `${LAN}.nowhere.invalid:443`);
    await until('let through for the network line', () =>
      readFileSync(join(dir, 'inside/fence'), 'utf8').trim().endsWith(`|${port}`),
    );
    let ended = false;
    request({ host: '127.0.0.1', port: PROXY, method: 'CONNECT', path: 'held.invalid:443' })
      .on('error', () => {})
      .on('connect', (_, s) => s.on('error', () => {}).on('close', () => (ended = true)))
      .end();
    await until('held', () => asked.includes('held.invalid:443'));
    await delay(700);
    assert.equal(ended, false, 'nothing has changed');
    rmSync(join(dir, 'proxy'));
    await until('the connection that went through it ends', () => ended, 3000);
    await until('switched off', async () => (await status()) === 502, 3000);
    await until('closed again', () => readFileSync(join(dir, 'inside/fence'), 'utf8').trim().endsWith('|'));
    vpn.close();
    const now = [calls('start'), readFileSync(join(dir, 'calls'), 'utf8').split(' bash -s').length];
    assert.deepEqual(now, before);
  });
});
