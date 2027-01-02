// Connecting members' computers (D-85): pairing, disconnecting, reconnecting and unpairing, and whether the computer's
// side can reach the service (INV-01, INV-07, INV-09, INV-18).
// The entry, the install script and the connection program are real; only the agent's main program is a stand-in. The
// real agent is in computer-task.test.ts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect as tcp } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { connect as tls } from 'node:tls';

import { CLAUDE_VERSION, type Computers, claudePin, createComputers, entryProblem } from '../../src/computers/index.ts';
import type { Card, ComputerJob, ComputerProcess, Identity } from '../../src/contracts/index.ts';
import { until } from '../support/channel-drivers.ts';
import { FakeComputer } from '../support/computer.ts';
import { testPort } from '../support/ports.ts';

const HOST = '127.0.0.1';
/** Uses this port and the next; spaced apart so that test files running together do not clash. */
const PORT = testPort();
const boss: Identity = { channel: 'feishu', id: 'boss', name: '老板' };
const local: Identity = { channel: 'cli', id: 'ops', name: 'ops（本机）' };
const zhang: Identity = { channel: 'feishu', id: 'zhang', name: '张三' };
const li: Identity = { channel: 'feishu', id: 'li', name: '李四' };

/**
 * The entry process started by this test; other tests running now have theirs, which must be left alone. bwrap starts a
 * parent of the same name first, and the innermost one is needed.
 */
function entryPid(): number {
  const under = (pid: number): number[] => {
    const own = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number);
    return own.flatMap((p) => [p, ...under(p)]);
  };
  const line = (p: number) => readFileSync(`/proc/${p}/cmdline`, 'utf8');
  const pid = under(process.pid).findLast((p) => /entry-child/.test(line(p)) && !line(p).startsWith('bwrap'));
  assert.ok(pid, 'the entry process is running');
  return pid;
}

/** A service with only the computer part: private cards are recorded in cards. */
class Service {
  readonly dir = mkdtempSync(join(homedir(), 'th-computers-'));
  readonly db = new DatabaseSync(':memory:');
  readonly cards: { card: Card; to: string[] }[] = [];
  readonly logs: string[] = [];
  readonly computers: Computers;
  up = false;

  constructor() {
    this.computers = createComputers({
      ...{ db: this.db, dataDir: this.dir, host: HOST, port: PORT, graceMs: 4000 },
      admins: () => ['feishu:boss'],
      mayApprove: (who) => who === 'feishu:boss' || who.startsWith('cli:'),
      tell: async (card, to) => this.cards.push({ card, to }),
      settle: async (card) => this.cards.push({ card, to: [] }),
      log: (m) => this.logs.push(m),
    });
    this.computers.open();
    const knock = () =>
      tcp({ host: HOST, port: PORT }, () => {
        this.up = true;
      }).on('error', () => setTimeout(knock, 100));
    knock();
  }

  /** The latest card whose ID starts with kind. */
  card(kind: string) {
    const c = this.cards.findLast((x) => x.card.id.startsWith(kind));
    assert.ok(c, `no ${kind} card: ${this.cards.map((x) => x.card.id)}`);
    return c;
  }

  press(kind: string, button: string, by: Identity) {
    const r = this.computers.press(this.card(kind).card.id, button, by);
    if (r?.card) this.cards.push({ card: r.card, to: [] });
    return r;
  }
  command = () => /```sh\n(.+)\n```/.exec(this.card('computer:invite').card.answer ?? '')?.[1] as string;
  online = (who: Identity) => this.computers.of(who).filter((c) => c.online);

  /** Waits until Feishu shows this number to check. */
  shows = (number: string) =>
    until(`Feishu shows ${number}`, () => {
      const c = this.cards.findLast((x) => x.card.title.startsWith('确认配对'))?.card;
      return !!c?.lines[0]?.replace(' ', '').includes(number);
    });

  /** Goes through one pairing. */
  async pair(who: Identity, pc: FakeComputer): Promise<string> {
    if (this.computers.connect(who).includes('管理员')) this.press('computer:allow', 'yes', boss);
    const number = await pc.pair(this.command());
    await this.shows(number);
    assert.equal(this.press('computer:pair', 'yes', who)?.ok, true);
    await until('the computer connects', () => this.online(who).length > 0);
    return this.online(who).at(-1)?.id as string;
  }

  close() {
    this.computers.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Starts a turn on the computer. */
function start(s: Service, id: string, o: Partial<ComputerJob> = {}) {
  const got = {
    out: '',
    files: {} as Record<string, string>,
    asks: [] as string[],
    error: '',
    code: undefined as unknown,
  };
  const process: ComputerProcess = s.computers.start(id, {
    ...{ sessionKey: 'task-1', args: ['--x'], env: {}, files: [], log: () => {} },
    received: (name, data) => {
      got.files[name] = data.toString();
    },
    model: async ({ path, body }) => {
      got.asks.push(`${path} ${body}`);
      return {
        status: 200,
        headers: {},
        body: (async function* () {
          yield Buffer.from('模型说的话');
        })(),
      };
    },
    ...o,
  });
  process.stdout.on('data', (b) => {
    got.out += b;
  });
  process.on('error', (e) => {
    got.error = e.message;
  });
  process.on('exit', (code) => {
    got.code = code;
  });
  /** Has it do one thing and waits for one line. */
  const todo = async (...what: string[]): Promise<unknown> => {
    const from = got.out.length;
    process.stdin.write(`${JSON.stringify(what)}\n`);
    await until(`the agent finishes ${what[0]}`, () => got.out.slice(from).includes('\n'));
    return JSON.parse(got.out.slice(from).split('\n')[0] as string);
  };
  return { process, got, todo };
}

let s: Service;
/** The command used to pair the first computer. */
let used = '';
const pcs: FakeComputer[] = [];
const computer = () => {
  const pc = new FakeComputer();
  pcs.push(pc);
  return pc;
};
before(async () => {
  s = new Service();
  await until('the entry starts listening', () => s.up);
});
after(() => {
  for (const pc of pcs) pc.dispose();
  s.close();
  for (const { card: c } of s.cards)
    assert.ok(c.lines.length || c.answer, `"${c.title}" has only a title and does not say what comes next`);
});

test('the first time, an admin approves and the person runs the command and checks the number to pair; runs a turn, returns a file and asks the model', async () => {
  assert.match(s.computers.connect(zhang), /已通知管理员/);
  assert.deepEqual(s.card('computer:allow').to, ['feishu:boss']);
  assert.equal(s.press('computer:allow', 'yes', zhang)?.ok, false, 'cannot approve themselves');
  // Clicking in the admin console works like an admin clicking the card (D-112), but only the person can confirm the
  // pairing; see below.
  s.press('computer:allow', 'no', local);
  assert.match(JSON.stringify(s.cards.at(-1)), /本机/);
  s.computers.connect(zhang);
  s.press('computer:allow', 'yes', boss);
  assert.deepEqual(s.card('computer:invite').to, ['feishu:zhang'], 'the command goes only to the person');

  const pc = computer();
  used = s.command();
  const number = await pc.pair(used);
  assert.match(pc.said, /张三 的飞书账号/, 'the computer says whose account it connects to');
  await s.shows(number);
  assert.equal(s.press('computer:pair', 'yes', li)?.ok, false, 'nobody else can confirm');
  assert.equal(s.computers.of(zhang).length, 0, 'not paired without confirmation');
  s.press('computer:pair', 'yes', zhang);
  await until('the computer connects', () => s.online(zhang).length === 1);

  const id = s.online(zhang)[0]?.id as string;
  const files = [{ path: 'in/说明.txt', data: Buffer.from('附件') }];
  const { process, got, todo } = start(s, id, { files });
  assert.deepEqual(await todo('args'), ['--x']);
  assert.equal(await todo('read', 'in/说明.txt'), '附件');
  assert.deepEqual(await todo('ask', '/v1/messages', '问'), { status: 200, text: '模型说的话' });
  assert.deepEqual(got.asks, ['/v1/messages 问']);
  await todo('write', 'out/结果.txt', '做好了');
  process.stdin.end();
  await until('end', () => got.code !== undefined);
  assert.equal(got.code, 0);
  assert.deepEqual(got.files, { '结果.txt': '做好了' });
});

test('INV-01, INV-18: the computer sees no credentials of the service, other programs cannot use the model port, and claiming to be another task does not work', async () => {
  const id = s.online(zhang)[0]?.id as string;
  const a = start(s, id, { sessionKey: 'a' });
  const b = start(s, id, { sessionKey: 'b' });
  const env = (await a.todo('env')) as Record<string, string>;
  assert.equal(env.ANTHROPIC_API_KEY, 'on-the-server');
  const base = new URL(env.ANTHROPIC_BASE_URL as string);
  assert.equal(
    (await fetch(`${base.origin}/v1/messages`, { method: 'POST' })).status,
    403,
    'a request without the token is refused',
  );
  await b.todo('ask', '/v1/messages', 'b 问的');
  assert.deepEqual([a.got.asks, b.got.asks], [[], ['/v1/messages b 问的']], 'it belongs to the turn that started it');
  for (const p of [a, b]) p.process.kill('SIGKILL');
  await until('all stopped', () => a.got.code !== undefined && b.got.code !== undefined);
});

test('INV-18: a certificate that was never paired is refused in the handshake, and the pairing port is normally closed', async () => {
  const dir = mkdtempSync(join(homedir(), 'th-cert-'));
  const [key, cert] = [join(dir, 'k'), join(dir, 'c')];
  const curve = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
  execFileSync('openssl', ['req', '-x509', ...curve, '-keyout', key, '-out', cert, '-subj', '/CN=x'], {
    stdio: 'pipe',
  });
  const other = { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  rmSync(dir, { recursive: true });
  // It speaks exactly like the real connection program, except for the certificate.
  const version = JSON.parse(readFileSync(join((pcs[0] as FakeComputer).root, 'program/version.json'), 'utf8'));
  const words = Buffer.from(
    JSON.stringify({ t: 'hello', version, link: '', got: 0, home: '/', tasks: '/t', sep: '/' }),
  );
  const size = Buffer.alloc(8);
  size.writeUInt32BE(words.length, 0);
  const knock = (own: { key?: string; cert?: string }) =>
    new Promise<string>((done) => {
      const c = tls({ host: HOST, port: PORT, rejectUnauthorized: false, ...own });
      c.on('secureConnect', () => c.write(Buffer.concat([size, words])));
      c.on('data', () => done('有答复'));
      c.on('error', (e: NodeJS.ErrnoException) => done(e.code ?? e.message));
      c.on('close', () => done('断开'));
    });
  assert.match(await knock({}), /ALERT|断开|RESET/);
  assert.match(await knock(other), /ALERT|断开|RESET/);
  const plain = await new Promise<string>((done) => {
    const c = tcp({ host: HOST, port: PORT }, () => c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
    let said = '';
    c.on('data', (b) => {
      said += b.toString('latin1');
    });
    c.on('close', () => done(said));
    c.on('error', () => done(said));
  });
  assert.doesNotMatch(plain, /HTTP/, 'anything but TLS is disconnected at once');
  await assert.rejects(
    new Promise((ok, no) => tcp({ host: HOST, port: PORT + 1 }, () => ok('')).on('error', no)),
    /ECONNREFUSED/,
  );
});

test('INV-18: the entry process sees neither the data directory, home directory nor environment variables, and has no privileges', async () => {
  const pid = entryPid();
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  assert.match(status, /CapEff:\s+0000000000000000/);
  assert.equal(readFileSync(`/proc/${pid}/environ`, 'utf8').replace(/PWD=[^\0]*\0/g, ''), '');
  const mounts = readFileSync(`/proc/${pid}/mountinfo`, 'utf8');
  for (const hidden of [homedir(), '/tmp', '/run', s.dir])
    assert.ok(
      mounts.split('\n').some((l) => l.split(' ')[4] === hidden && l.includes('tmpfs')),
      `${hidden} is empty`,
    );
});

test('INV-18: a command works once, a wrong token gets no answer, and another server cannot pretend to be this one', async () => {
  s.computers.connect(zhang);
  const command = s.command();
  const url = /https:\S+/.exec(command)?.[0].replace(/\/sh\).*$/, '') as string;
  const run = async (u: string, pin?: string) => {
    const p = pin ?? (/sha256\/\/[^']+/.exec(command)?.[0] as string);
    const c = spawn('curl', ['-fsSk', '--pinnedpubkey', p, u], { stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    c.stdout.on('data', (b) => {
      said += b;
    });
    const code = await new Promise((r) => c.on('close', r));
    return { code, said };
  };
  assert.match((await run(`${url}/sh`)).said, /#!\/bin\/sh/);
  assert.equal(
    (await run(`${url}/sh`, `sha256//${Buffer.alloc(32).toString('base64')}`)).code,
    90,
    'does not connect when the fingerprint does not match',
  );
  assert.equal((await run(url.replace(/[^/]+$/, 'x'.repeat(24)))).code, 22, 'guessing the token gets a 404');

  const pc = computer();
  await s.shows(await pc.pair(command));
  assert.equal((await run(`${url}/invite`)).code, 22, 'a used command does not work again');
  s.press('computer:pair', 'no', zhang);
  await pc.ended();
  assert.match(pc.said, /已被拒绝/);
  assert.equal(s.computers.of(zhang).length, 1);
});

test('a short disconnect loses nothing and the task goes on; after a long one both sides stop, INV-09', async () => {
  const pc = pcs[0] as FakeComputer;
  const id = s.online(zhang)[0]?.id as string;
  const one = start(s, id);
  assert.equal(await one.todo('echo', '断开前'), '断开前');
  // The entry process dies and comes back; both sides see the connection drop.
  process.kill(entryPid(), 'SIGKILL');
  await until('disconnected', () => !s.online(zhang).length);
  one.process.stdin.write(`${JSON.stringify(['echo', '断开时说的'])}\n`);
  await until('reconnects and catches up', () => one.got.out.includes('断开时说的'), 20_000);
  assert.equal(one.got.code, undefined);

  await one.todo('leave-behind');
  assert.equal(pc.alive('sleep').length, 2);
  pc.freeze();
  await until('the service counts it as ended', () => one.got.code !== undefined, 15_000);
  assert.match(one.got.error, /断开/);
  pc.thaw();
  await until(
    'every process on the computer stopped, detached ones too',
    () => !pc.alive('stub-claude').length && !pc.alive('sleep').length,
    15_000,
  );
  await until('reconnects by itself', () => s.online(zhang).length === 1, 15_000);

  // The other way round: the computer is fine but cannot reach the service. It stops by itself when nothing comes,
  // without being told.
  const two = start(s, id);
  await two.todo('leave-behind');
  const entry = entryPid();
  process.kill(entry, 'SIGSTOP');
  await until(
    'the computer stops it by itself',
    () => !pc.alive('stub-claude').length && !pc.alive('sleep').length,
    15_000,
  );
  process.kill(entry, 'SIGCONT');
  await until('the service counts it as ended too', () => two.got.code !== undefined, 20_000);
  await until('connected again after recovery', () => s.online(zhang).length === 1, 20_000);
});

test('stopping a turn also stops the processes it left in the background; closing the window disconnects, and opening it again connects', async () => {
  const pc = pcs[0] as FakeComputer;
  const id = s.online(zhang)[0]?.id as string;
  const one = start(s, id);
  await one.todo('leave-behind');
  assert.equal(one.process.kill('SIGTERM'), true);
  await until('stops', () => one.got.code === 137);
  await until('the background one stopped too', () => !pc.alive('sleep').length);

  const two = start(s, id);
  await two.todo('echo', '在');
  pc.close();
  await until('the service knows at once', () => !s.online(zhang).length && two.got.code !== undefined, 2500);
  await until('nothing left on the computer', () => !pc.alive('').length);
  pc.open();
  await until('reconnected', () => s.online(zhang).length === 1);
});

test('running the pairing command again: a paired computer just reconnects, and an unpaired one is told it has expired', async () => {
  const pc = pcs[0] as FakeComputer;
  pc.close();
  await until('disconnected', () => !s.online(zhang).length);
  pc.paste(used);
  await until('reconnected', () => s.online(zhang).length === 1);
  assert.match(pc.said, /改用已保存的配对.*重新连接：.*connect\.command/su, 'says how to reconnect later');
  assert.equal(s.computers.of(zhang).length, 1, 'no extra pairing');
  const other = await computer().command(used);
  assert.match(other, /已失效/);
});

test('after the service is upgraded, the computer switches to the same version when it reconnects', async () => {
  const pc = pcs[0] as FakeComputer;
  pc.close();
  await until('disconnected', () => !s.online(zhang).length);
  const program = join(pc.root, 'program');
  const now = readFileSync(join(program, 'version.json'), 'utf8');
  writeFileSync(join(program, 'version.json'), '"旧的"');
  writeFileSync(join(program, 'old.js'), '');
  pc.open();
  await until("switched to the service's version", () => readFileSync(join(program, 'version.json'), 'utf8') === now);
  assert.equal(existsSync(join(program, 'old.js')), false, 'no files of the old version stay');
  await until('connected', () => s.online(zhang).length === 1);
  const one = start(s, s.online(zhang)[0]?.id as string);
  await one.todo('echo', '在');
});

test('disconnected in Feishu, the computer does not come back by itself; once unpaired it can never connect again, INV-18', async () => {
  const pc = pcs[0] as FakeComputer;
  s.computers.leave(zhang, undefined, false);
  await pc.ended();
  assert.match(pc.said, /已在飞书里断开/);
  assert.equal(s.computers.of(zhang).length, 1, 'still paired');
  pc.open();
  await until('reconnected', () => s.online(zhang).length === 1);
  const id = s.online(zhang)[0]?.id as string;
  const one = start(s, id);
  await one.todo('echo', '在');
  s.computers.leave(zhang, undefined, true);
  await until('the task stops', () => one.got.code !== undefined);
  await pc.ended();
  pc.open();
  await pc.ended();
  assert.match(pc.said, /不再接受/);
  assert.deepEqual(s.computers.of(zhang), []);
});

test('a task uses the computer only after its owner confirms, and nobody else can; after a refusal it can ask again', async () => {
  const pc = computer();
  const id = await s.pair(zhang, pc);
  const task = { sessionKey: 'feishu:t1', title: '整理桌面', from: 'private' as const };
  assert.match((s.computers.check(task, id, li) as { reason: string }).reason, /仅限 张三/);
  const asked = s.computers.check(task, id, zhang);
  assert.ok(!asked.ok && asked.notice);
  const card = asked.notice.card.id;
  assert.deepEqual(asked.notice.people, ['feishu:zhang']);
  assert.equal(s.computers.press(card, 'yes', li)?.ok, false);
  assert.equal(s.computers.press(card, 'no', zhang)?.opened, 'computer:feishu:t1');
  assert.match((s.computers.check(task, id, zhang) as { reason: string }).reason, /未允许/);
  const retry = s.computers.check(task, id, zhang);
  assert.ok(!retry.ok && retry.notice, 'asks again the next time it is needed');
  const allowed = s.computers.press(card, 'yes', zhang)?.card?.lines.join('\n') ?? '';
  assert.match(allowed, /张三 已允许使用电脑“.+”，任务会继续执行。24 小时内对这个任务有效/);
  assert.deepEqual(s.computers.check(task, id, zhang), { ok: true });
  assert.equal(
    s.computers.check({ ...task, sessionKey: 'feishu:t2' }, id, zhang).ok,
    false,
    'every task asks separately',
  );

  // Allowed for good from the private chat: withdrawing it stops what runs because of it, but not what was confirmed.
  const other = { ...task, sessionKey: 'feishu:t2' };
  assert.equal(s.computers.press('use:computer:feishu:t2', 'always', zhang)?.ok, true);
  assert.deepEqual(s.computers.check(other, id, zhang), { ok: true });
  const [own, relies] = [start(s, id, { sessionKey: task.sessionKey }), start(s, id, { sessionKey: other.sessionKey })];
  for (const x of [own, relies]) await x.todo('echo', '在');
  s.computers.withdraw(zhang, undefined);
  await until('stopped', () => relies.got.code !== undefined);
  assert.equal(own.got.code, undefined);
  const again = start(s, id, { sessionKey: other.sessionKey });
  await until('cannot start again', () => again.got.code !== undefined);
  assert.match(again.got.error, /收回/);
  assert.equal(s.computers.check(other, id, zhang).ok, false, 'asks again');
  pc.close();
  await until('disconnected', () => !s.online(zhang).length);
  assert.match((s.computers.check(task, id, zhang) as { reason: string }).reason, /未连接/);
});

test('INV-18: the entry can listen only on an internal address', () => {
  for (const host of ['0.0.0.0', '::', '8.8.8.8', '192.0.2.2', 'example.com', ''])
    assert.match(entryProblem(host) ?? '', /内网/);
  for (const host of ['10.1.2.3', '172.20.0.5', '192.168.1.9', '100.100.1.1', 'fd00::1'])
    assert.equal(entryProblem(host), undefined);
});

test('the agent downloaded on the computer is the same version the service uses', () => {
  const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8')).packages;
  const sdk = 'node_modules/@anthropic-ai/claude-agent-sdk';
  assert.equal(CLAUDE_VERSION, lock[sdk].version);
  for (const p of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'] as const)
    assert.equal(claudePin(p).integrity, lock[`${sdk}-${p}`].integrity, `${p}: update pins.ts from package-lock.json`);
});
