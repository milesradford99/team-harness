// The service in the virtual machine of a Mac or Windows computer (D-122): people reach it at the address of the
// computer outside, which forwards to 127.0.0.1 here. The virtual machine's own address looks internal too, so using
// that one gives no error, only links nobody can open.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CLI, configure, NODE_ARGS } from '../../../test/support/brain.ts';
import { until } from '../../../test/support/channel-drivers.ts';
import { Lab, setupAccess } from '../../../test/support/lab.ts';
import { testPort } from '../../../test/support/ports.ts';
import { WebClient } from '../../../test/support/web-client.ts';
import { ownAddresses } from '../../computers/index.ts';
import { readSettings, Secrets, type Settings } from '../../config/index.ts';
import type { ChannelAdapter, Inbox } from '../../contracts/index.ts';
import { taskPageFor } from '../task-page.ts';

/** An address this machine does not have, as in the real thing. */
const COMPUTER = '10.9.8.7';
const lab = new Lab([], { inMemory: true });
let [web, dataDir, file]: [WebClient | undefined, string, string] = [undefined, '', ''];
const say = (addresses: string[]) => writeFileSync(file, JSON.stringify({ addresses, loopback: '127.0.0.2' }));
const args = () => [...NODE_ARGS, CLI, '--data-dir', dataDir];

before(async () => {
  dataDir = lab.dir('vm-');
  file = join(lab.dir('outside-'), 'outside.json');
  process.env.TH_OUTSIDE = file;
  say([COMPUTER, '8.8.8.8']);
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9' });
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec(`CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1')`);
  db.close();
});
after(async () => {
  delete process.env.TH_OUTSIDE;
  await web?.stop();
  await lab.close();
});

test('INV-18, INV-20: the pages offer the addresses of the computer outside, never a public one or that of the virtual machine; a new network counts at once', async () => {
  const env = { TH_OUTSIDE: file, SSH_CONNECTION: '1 2 3 4', BROWSER: '' };
  web = await WebClient.start(process.execPath, args(), env);
  assert.match(web.base, /^http:\/\/127\.0\.0\.1:17788\//, 'the one port that is forwarded');
  assert.doesNotMatch(web.output, /ssh -N/, 'the browser outside needs no tunnel');
  const own = ownAddresses();
  for (const [page, key] of [
    ['computers', 'computers'],
    ['task-page', 'taskPage'],
  ] as const) {
    const saved = () => readSettings(dataDir)?.[key];
    say([COMPUTER, '8.8.8.8']);
    const { body } = await web.open(page);
    assert.ok(body.includes(COMPUTER), page);
    for (const a of ['8.8.8.8', ...own]) assert.ok(!body.includes(`value="${a}"`), `${page} offers ${a}`);
    for (const listen of ['8.8.8.8', '0.0.0.0', '127.0.0.1', ...own]) {
      await web.press(`${page}-on`, { listen, port: '7443' });
      assert.equal(saved(), undefined, listen);
    }
    say(['10.9.8.8']);
    await web.open(page);
    await web.press(`${page}-on`, { listen: COMPUTER, port: '7443' });
    assert.equal(saved(), undefined, 'the address from before');
    await web.press(`${page}-on`, { listen: '10.9.8.8', port: '7443' });
    assert.deepEqual(saved(), { listen: '10.9.8.8', port: 7443 });
    await web.open(page);
    await web.press(`${page}-off`);
  }
});

test('a port that is taken in the virtual machine is refused, also when another address was chosen for it', async () => {
  assert.ok(web);
  const other = '10.9.8.8';
  say([COMPUTER, other]);
  const on = async (page: string, listen: string, port: number) => {
    await web?.open(page);
    const { body } = (await web?.press(`${page}-on`, { listen, port: String(port) })) ?? { body: '' };
    return body.includes('其他功能已使用该端口');
  };
  assert.ok(await on('task-page', COMPUTER, 17788), 'the admin console');
  assert.ok(await on('computers', COMPUTER, 17787), 'pairing would take the port of the admin console');
  assert.ok(!(await on('task-page', COMPUTER, 7444)));
  assert.ok(await on('computers', other, 7443), 'pairing would take the port of the task page');
  assert.ok(!(await on('computers', other, 7446)));
  const { computers, taskPage } = readSettings(dataDir) ?? {};
  assert.deepEqual([computers?.port, taskPage?.port], [7446, 7444]);
  for (const page of ['computers', 'task-page']) {
    await web.open(page);
    await web.press(`${page}-off`);
  }
});

test('INV-20: the task page listens on 127.0.0.1 only', async () => {
  say([COMPUTER]);
  const port = testPort();
  const state = { db: new DatabaseSync(':memory:'), dataDir, secrets: new Secrets(dataDir) };
  const settings = { taskPage: { listen: COMPUTER, port } } as unknown as Settings;
  const page = taskPageFor(state, settings, {} as ChannelAdapter, () => ({}) as Inbox);
  assert.ok(page);
  page.open();
  const answers = (host: string) =>
    fetch(`http://${host}:${port}/`).then(
      (r) => r.ok,
      () => false,
    );
  try {
    for (let n = 0; n < 100 && !(await answers('127.0.0.1')); n++) await delay(100);
    assert.ok(await answers('127.0.0.1'));
    for (const a of ownAddresses()) assert.equal(await answers(a), false, a);
  } finally {
    page.close();
  }
});

test('a second admin console says that one is already open', async () => {
  await assert.rejects(WebClient.start(process.execPath, args(), { TH_OUTSIDE: file }), /端口 17788 已被占用/);
});

test('127.0.0.1 as the address of the VPN software means the computer outside', async () => {
  assert.ok(web);
  let asked = 0;
  const vpn = createServer((s) => {
    asked++;
    s.destroy();
  }).unref();
  const port = await new Promise<number>((done) => {
    vpn.listen(0, '127.0.0.2', () => done((vpn.address() as { port: number }).port));
  });
  for (const host of ['127.0.0.1', 'http://[::1]']) {
    await web.open('guide/line');
    const before = asked;
    await web.press('line-test', { proxy: `${host}:${port}` });
    await until(`asked the proxy outside: ${host}`, () => asked > before);
  }
  const line = { proxy: 'http://127.0.0.2:7890', exit: { ip: '203.0.113.1', region: 'US' } };
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9', line });
  const { body } = await web.open('guide/line');
  assert.ok(body.includes('value="127.0.0.1:7890"') && !body.includes('127.0.0.2'), 'shown as people know it');
  vpn.close();
});
