// Sign-in, encryption and ports of the task page (D-96, INV-20): the session layer, service and entry process are real;
// the agent and Feishu are fake.
// How the list is worked out and who can click are in test/contracts/inbox.test.ts; the switch in the admin console is
// in task-page-web.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, connect as tcp } from 'node:net';
import { homedir } from 'node:os';
import { after, before, describe, it } from 'node:test';
import { boxed, isInside } from '../../src/computers/index.ts';
import type { CardFeedback, Identity, Question, TaskPageDesk, ThreadRef } from '../../src/contracts/index.ts';
import {
  createTaskPage,
  type List,
  type Room,
  type TaskPage,
  type TaskPageOptions,
} from '../../src/task-page/index.ts';
import { APPROVER, type Driver, feishuDriver, removeDirs, setup, until } from '../support/channel-drivers.ts';
import { testPort } from '../support/ports.ts';
import { FakeDevice } from '../support/task-page.ts';

const HOST = '127.0.0.1';
const PORT = testPort();
const DATA = '/tmp/th-task-page-data';
const SECRET = '库存服务的数据库密码改在哪里';
const ASK: Question[] = [
  { question: '要兼容旧接口吗？', multiSelect: false, options: [{ label: '兼容', description: '' }] },
];

type Setup = Awaited<ReturnType<typeof setup>>;
let t: Setup & { d: Driver };
let taskPage: TaskPage;
/** The service's clock, moved forward in tests. */
let ahead = 0;

const make = (o: Partial<TaskPageOptions> = {}) =>
  createTaskPage({
    ...{ db: t.db, host: HOST, port: PORT, channel: t.d.adapter, inbox: () => t.sessions.inbox, inside: isInside },
    ...{ render: (m) => m, box: (child) => boxed(child, DATA), now: () => Date.now() + ahead },
    zone: () => 'Asia/Shanghai',
    log: (m) => process.env.TH_TEST_LOG && console.error(m),
    ...o,
  });

/** The latest link received in the private chat, which is what Feishu opens. */
async function link(who: string): Promise<string> {
  const place = `dm:${who}`;
  const all = () =>
    [
      ...t.d
        .brainTexts(place)
        .join('\n')
        .matchAll(/"default_url":"([^"]+)"/g),
      // The button has Feishu open the web page, with the real address in a parameter.
    ].flatMap(([, u]) => new URL(u as string).searchParams.get('url') ?? []);
  const n = all().length;
  await t.d.say(place, who, '/tasks', true);
  await until('got the link', () => all().length > n);
  return all().at(-1) as string;
}
async function signIn(who: string): Promise<FakeDevice> {
  const p = new FakeDevice(await link(who));
  assert.equal(await p.enroll(), true);
  return p;
}
const up = async () => (await fetch(`http://${HOST}:${PORT}/`).catch(() => undefined))?.status === 200;
async function reach() {
  for (let n = 0; n < 100 && !(await up()); n++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(await up(), 'the entry is open');
}

describe('the task page', { timeout: 60_000 }, () => {
  before(async () => {
    const desk: TaskPageDesk = {
      invite: (who: Identity, room: ThreadRef) => taskPage.invite(who, room),
      leave: (who) => taskPage.leave(who),
    };
    t = await setup(feishuDriver, { taskPage: desk });
    t.executor.play = async (r) => (r.prompt.includes('翻页') ? ASK : `查好了：${SECRET}`);
    taskPage = make();
    taskPage.open();
    await reach();
    await t.d.say('a', 'pm-bob', '修翻页', true);
    await until('asked', () => !!t.executor.turns[0]?.end);
    await t.d.say('b', 'qa-amy', SECRET, true);
    await until('answered', () => !!t.executor.turns[1]?.end);
    await t.sessions.idle();
  });
  after(async () => {
    taskPage?.close();
    t?.d.close();
    await removeDirs();
  });

  it('INV-20: a link works once and expires, and asking for another voids the old one; a sign-in on a new device is reported to the person privately', async () => {
    const [first, second] = [await link('pm-bob'), await link('pm-bob')];
    assert.equal(await new FakeDevice(first).enroll(), false, 'the old link');
    assert.equal(await new FakeDevice(second).enroll('测试手机'), true);
    assert.match(t.d.brainTexts('dm:pm-bob').join('\n'), /已在新设备上登录任务页：测试手机/);
    assert.equal(await new FakeDevice(second).enroll(), false, 'a used link');
    const late = await link('pm-bob');
    ahead = 11 * 60_000;
    const slow = new FakeDevice(late);
    slow.ahead = ahead;
    assert.equal(await slow.enroll(), false, 'an expired link');
    ahead = 0;
  });

  it("INV-20: a link's key can only be exchanged for a device, not used as a sign-in itself", async () => {
    const p = new FakeDevice(await link('pm-bob'));
    assert.equal((await p.ask({ do: 'list' }))?.ok, false);
    assert.equal(await p.enroll(), true);
    assert.equal((await p.ask({ do: 'list' }))?.zone, 'Asia/Shanghai', 'the page learns the time zone (D-129)');
  });

  it("INV-20: the key decides who acts: others' tasks cannot be seen, clicked or spoken in, even with their ID", async () => {
    const [bob, amy] = [await signIn('pm-bob'), await signIn('qa-amy')];
    const [mine] = (await bob.value<List>({ do: 'list' })).items;
    assert.ok(mine);
    assert.equal(mine.kind, 'answer');
    assert.ok(!(await amy.value<List>({ do: 'list' })).items.some((i) => i.id === mine.id));
    assert.equal(await amy.value({ do: 'open', id: mine.id }), undefined);
    const turns = t.executor.turns.length;
    const press = { do: 'press', id: mine.id, button: 'pick:0:0', basis: mine.basis } as const;
    // Stating another identity in the request does not count either.
    const claimed = { ...press, who: { channel: 'feishu', id: 'on_pm', name: 'pm-bob' } };
    assert.equal((await amy.value<CardFeedback>(claimed)).ok, false);
    assert.equal((await amy.value<CardFeedback>({ do: 'say', id: mine.id, text: '不用了' })).ok, false);
    assert.equal(t.executor.turns.length, turns);
    assert.equal((await bob.value<CardFeedback>(press)).ok, true);
    await until('carries on', () => t.executor.turns.length === turns + 1);
    await t.sessions.idle();
  });

  it('INV-20: requests sent again unchanged, altered by a byte, too old or from before a service restart do not count', async () => {
    const amy = await signIn('qa-amy');
    const [item] = (await amy.value<List>({ do: 'list' })).items;
    assert.ok(item);
    const op = 'one-op';
    const seen = { do: 'press', id: item.id, button: 'seen', basis: item.basis } as const;
    assert.equal((await amy.ask(seen, { op }))?.ok, true);
    const sent = amy.last;
    await amy.value({ ...seen, button: 'unseen' });
    const kind = async () => (await amy.value<List>({ do: 'list' })).items.find((i) => i.id === item.id)?.kind;
    assert.equal(await kind(), 'result');

    assert.equal((await amy.post(sent)).status, 200, 'the reply is encrypted and says it was received before');
    const again = await amy.ask(seen, { op });
    assert.ok(again && !again.ok && again.why === 'repeat');
    const bent = sent.slice();
    bent[bent.length - 1] = (bent.at(-1) as number) ^ 1;
    assert.equal((await amy.post(bent)).status, 401);
    const old = await amy.ask(seen, { at: Date.now() - 6 * 60_000 });
    assert.ok(old && !old.ok && old.why === 'clock' && Math.abs(old.now - Date.now()) < 5000);

    const before = Date.now() - 1;
    const next = make();
    const replayed = new FakeDevice(`x#${amy.id}${Buffer.from(amy.key).toString('hex')}`);
    replayed.post = async (body) => {
      const bytes = (await next.answer(body)) as Uint8Array<ArrayBuffer> | undefined;
      return { status: bytes ? 200 : 401, bytes: bytes ?? new Uint8Array() };
    };
    const early = await replayed.ask(seen, { at: before });
    assert.ok(early && !early.ok && early.why === 'clock');
    assert.equal(await kind(), 'result', 'not one of them counted');
  });

  it('INV-20: stops working at once after signing out, expiring or removal by an admin', async () => {
    const amy = await signIn('qa-amy');
    const other = await signIn('qa-amy');
    await other.value({ do: 'leave' });
    assert.equal(await other.ask({ do: 'list' }), undefined);
    assert.ok(await amy.ask({ do: 'list' }), 'only that device signed out');
    await t.d.say('dm:qa-amy', 'qa-amy', '/tasks off', true);
    await until('exited', () => /已退出全部/.test(t.d.brainTexts('dm:qa-amy').join('\n')));
    assert.equal(await amy.ask({ do: 'list' }), undefined);

    const idle = await signIn('qa-amy');
    ahead = 31 * 24 * 3600_000;
    assert.equal(await idle.ask({ do: 'list' }, { at: Date.now() + ahead }), undefined, 'unused for 30 days');
    ahead = 0;
  });

  it('a new task starts in their private chat with the bot and counts as said by them', async () => {
    const bob = await signIn('pm-bob');
    const n = t.executor.turns.length;
    assert.equal((await bob.value<CardFeedback>({ do: 'new', text: '整理接口文档' })).ok, true);
    await until('start', () => t.executor.turns.length > n);
    const turn = t.executor.turns.at(-1);
    assert.deepEqual([turn?.commander.name, turn?.prompt.includes('整理接口文档')], ['pm-bob', true]);
    assert.match(t.d.brainTexts('dm:pm-bob').join('\n'), /pm-bob 在任务页发送：整理接口文档/);
    await t.sessions.idle();
  });

  it('a new task can go to a group: lists only groups whose main chat they used the bot in and can still use, and refuses any other', async () => {
    const bob = await signIn('pm-bob');
    assert.deepEqual(await bob.value<Room[]>({ do: 'rooms' }), []);
    await t.d.say('chat', 'pm-bob', '在吗', true);
    await until('answered', () => t.executor.turns.at(-1)?.prompt.includes('在吗') === true);
    await t.sessions.idle();
    const [room, ...more] = await bob.value<Room[]>({ do: 'rooms' });
    assert.ok(room);
    assert.deepEqual(more, []);
    assert.deepEqual(await (await signIn('qa-amy')).value<Room[]>({ do: 'rooms' }), []);
    const n = t.executor.turns.length;
    const start = (id: string) => bob.value<CardFeedback>({ do: 'new', text: '更新发布说明', room: id });
    assert.equal((await start('|oc_other')).ok, false);
    assert.equal(t.executor.turns.length, n);
    assert.equal((await start(room.id)).ok, true);
    await until('start', () => t.executor.turns.length > n);
    assert.equal(t.executor.turns.at(-1)?.commander.name, 'pm-bob');
    assert.match(t.d.brainTexts('chat').join('\n'), /pm-bob 在任务页发送：更新发布说明/);
    await t.sessions.idle();
  });

  it("INV-20: someone listening on the network sees neither the content, the key in the link nor the device's key", async () => {
    const heard: Buffer[] = [];
    const tap = createServer((a) => {
      const b = tcp({ host: HOST, port: PORT });
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        from.on('data', (bytes: Buffer) => heard.push(bytes) && to.write(bytes));
        from.on('end', () => to.end());
        from.on('error', () => {});
      }
    });
    await new Promise<void>((done) => tap.listen(0, HOST, done));
    const to = `http://${HOST}:${(tap.address() as { port: number }).port}/`;
    const amy = new FakeDevice((await link('qa-amy')).replace(/^.*#/, `${to}#`));
    const linkKey = amy.key;
    assert.equal(await amy.enroll(), true);
    const list = await amy.value<List>({ do: 'list' });
    assert.ok(JSON.stringify(list).includes(SECRET), 'the person can see it');
    const wire = Buffer.concat(heard);
    for (const key of [linkKey, amy.key].map((k) => Buffer.from(k)))
      for (const form of [key, Buffer.from(key.toString('hex')), Buffer.from(key.toString('base64'))])
        assert.equal(wire.includes(form), false);
    assert.equal(wire.includes(SECRET), false);
    assert.equal(wire.includes('qa-amy'), false);
    tap.close();
  });

  it('INV-20: the process that holds the port has no privileges, environment variables or files; it is started again when it stops', async () => {
    // Other tests running now may have one too, so find our own: bwrap starts a parent of the same name first, and the
    // innermost one is needed.
    const under = (pid: number): number[] => {
      const own = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ').filter(Boolean).map(Number);
      return own.flatMap((p) => [p, ...under(p)]);
    };
    const nameOf = (pid: number) => readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const find = () => under(process.pid).filter((p) => /task-page\/door-child/.test(nameOf(p)));
    const pid = find().at(-1) as number;
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    assert.match(status, /CapEff:\s+0000000000000000/);
    assert.equal(readFileSync(`/proc/${pid}/environ`, 'utf8').replace(/PWD=[^\0]*\0/g, ''), '');
    const mounts = readFileSync(`/proc/${pid}/mountinfo`, 'utf8').split('\n');
    for (const hidden of [homedir(), '/tmp', '/run', DATA])
      assert.ok(
        mounts.some((l) => l.split(' ')[4] === hidden && l.includes('tmpfs')),
        `${hidden} is empty`,
      );
    process.kill(pid, 'SIGKILL');
    await until('stopped', () => !find().includes(pid));
    await reach();
  });

  it('INV-20: the entry serves only fixed page files and nothing else, and refuses oversized content', async () => {
    const base = `http://${HOST}:${PORT}`;
    const page = await fetch(`${base}/`);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'; script-src 'self'/);
    const files = [...(await page.text()).matchAll(/(?:href|src)="(\/[^"]+)"/g)].map(([, f]) => f as string);
    for (const f of new Set(files)) assert.equal((await fetch(base + f)).status, 200, f);
    const mine = readdirSync(new URL('../../src/task-page/page', import.meta.url)).length;
    assert.ok(files.length > mine, 'every page file is listed, and all are fetched on opening');
    for (const path of ['/service.ts', '/../package.json', '/%2e%2e/%2e%2e/etc/passwd', '//etc/passwd', '/__proto__'])
      assert.equal((await fetch(base + path)).status, 404, path);
    // A browser normalizes the address first; here it is sent as is.
    const raw = execFileSync('curl', [
      '-s',
      '--path-as-is',
      '--noproxy',
      '*',
      '-o',
      '/dev/null',
      '-w',
      '%{http_code}',
      `${base}/../../etc/passwd`,
    ]);
    assert.equal(String(raw), '404');
    const big = await fetch(`${base}/ask`, { method: 'POST', body: new Uint8Array(300 * 1024) }).catch(() => undefined);
    assert.ok(!big || big.status === 413);
    assert.equal((await fetch(`${base}/ask`, { method: 'POST', body: new Uint8Array(8) })).status, 401);
  });

  it("the product's icon shows in browser tabs and bookmarks", async () => {
    const page = await (await fetch(`http://${HOST}:${PORT}/`)).text();
    const href = /<link rel="icon" href="([^"]+)"/.exec(page)?.[1] ?? '';
    assert.ok(href.startsWith('data:image/svg+xml,'), 'the icon is not an empty placeholder');
    const svg = decodeURIComponent(href.slice('data:image/svg+xml,'.length));
    assert.match(
      svg,
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#171717"\/>/,
    );
    assert.match(svg, /<\/svg>$/);
  });

  it('INV-20: listens only on an internal address', () => {
    for (const host of ['0.0.0.0', '8.8.8.8', '::', 'example.com']) assert.throws(() => make({ host }), /不是内网地址/);
  });

  it('INV-20: approvals work just once; a "permanent" approval from the task page is refused', async () => {
    const carol = await signIn(APPROVER);
    const n = t.executor.turns.length;
    t.executor.play = async () => undefined;
    await t.d.say('c', 'pm-bob', '改一下 sleep=300', true);
    await until('start', () => t.executor.turns.length === n + 1);
    t.wantsWrite(n);
    await until('done', () => !!t.executor.turns[n]?.end);
    await t.sessions.idle();
    const [card] = (await carol.value<List>({ do: 'list' })).items;
    assert.ok(card);
    assert.equal(card.kind, 'approve');
    const press = (button: string) =>
      carol.value<CardFeedback>({ do: 'press', id: card.id, button, basis: card.basis });
    for (const button of ['person', 'group', 'always']) assert.equal((await press(button)).ok, false, button);
    assert.equal(t.executor.turns.length, n + 1);
    assert.equal((await press('once')).ok, true);
    await until('runs again automatically', () => t.executor.turns.length === n + 2);
    await t.sessions.idle();
  });
});
