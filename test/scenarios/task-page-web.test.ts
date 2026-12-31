// The switch for the task page (D-96): the admin console accepts only an internal address of this server (INV-20) and
// can sign a device out; once it is in the configuration, the real service opens the entry, and the link from the
// private chat signs in.
// Details of sign-in and encryption are in task-page.test.ts.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { insideAddresses } from '../../src/computers/index.ts';
import { readSettings } from '../../src/config/index.ts';
import { type List, TaskPageStore } from '../../src/task-page/index.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess } from '../support/lab.ts';
import { testPort } from '../support/ports.ts';
import { FakeDevice } from '../support/task-page.ts';
import { text, WebClient } from '../support/web-client.ts';

const PORT = testPort();
const here = insideAddresses()[0] ?? '';
/** Some containers have only public addresses, where the page does not offer to enable it. */
const outside = !here;
const lab = new Lab([], { inMemory: true });
let [web, dataDir]: [WebClient, string] = [undefined as unknown as WebClient, ''];

const prepare = (dir: string) => setupAccess(dir, [], ['admin add terminal:ops-carol', 'open terminal:main']);

before(async () => {
  dataDir = lab.dir('task-page-');
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9' });
  prepare(dataDir);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec(`CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1')`);
  const store = new TaskPageStore(db);
  const who = { channel: 'terminal', id: 'pm-bob', name: 'pm-bob' };
  for (const name of ['iPhone（飞书内）', '旧手机']) {
    const { id } = store.invite(who, { space: 'dm-pm-bob', thread: '', private: true });
    const link = store.link(id);
    assert.ok(link && store.enroll(link, { id: name, key: new Uint8Array(32), name }));
  }
  db.close();
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
});
after(async () => {
  await web?.stop();
  await lab.close();
});

const on = () => readSettings(dataDir)?.taskPage;

test('INV-20: enabling accepts only an internal address of this server and does not save another; disabling turns it off', {
  skip: outside,
}, async () => {
  assert.match(text((await web.open('task-page')).body), /访问地址.*启用/);
  for (const listen of ['0.0.0.0', '8.8.8.8', '127.0.0.1', '']) {
    await web.press('task-page-on', { listen, port: '7445' });
    assert.equal(on(), undefined, listen);
  }
  await web.press('task-page-on', { listen: here, port: '7445' });
  assert.deepEqual(on(), { listen: here, port: 7445 });
  assert.match(text((await web.open('task-page')).body), /端口 7445/);
  await web.press('task-page-off');
  assert.equal(on(), undefined);
});

test('shows who is signed in on which devices, and can sign one out', async () => {
  assert.match((await web.open('search?q=手机')).body, /href="task-page"/);
  assert.match(text((await web.open('task-page')).body), /pm-bob iPhone（飞书内）.*旧手机/);
  await web.press('task-page-drop', { id: '旧手机' });
  const now = text((await web.open('task-page')).body);
  assert.match(now, /iPhone（飞书内）/);
  assert.doesNotMatch(now, /旧手机/);
});

const start = (listen: string) => {
  const dir = lab.dir('task-page-on-');
  prepare(dir);
  const settings = { taskPage: { listen, port: PORT } };
  return BrainProcess.start({ dataDir: dir, modelUrl: 'http://127.0.0.1:9', user: 'pm-bob', settings });
};

test("a configured service opens the entry: /tasks in a private chat gives a link, and signing in shows the person's own list", async () => {
  const brain = start('127.0.0.1');
  try {
    // Only someone who has spoken in the group counts as a member.
    brain.send('大家好');
    brain.send('/private');
    brain.send('/say /tasks');
    const found = await brain.waitFor(/#[0-9a-f]{96}/);
    const device = new FakeDevice(/http:\/\/\S+#[0-9a-f]{96}/.exec(found)?.[0] ?? '');
    assert.equal(device.url, `http://127.0.0.1:${PORT}/`);
    for (let n = 0; n < 50 && !/任务页已启用/.test(brain.errors); n++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await device.enroll(), true);
    const { name, items } = await device.value<List>({ do: 'list' });
    assert.deepEqual([name, items.map((i) => i.title)], ['pm-bob', ['大家好']]);
    await brain.waitFor(/已在新设备上登录任务页/);
  } finally {
    brain.kill('SIGTERM');
    await brain.exited;
  }
});

test('INV-20: with a public address in the configuration file, the service does not start and says why', async () => {
  const brain = start('8.8.8.8');
  assert.notEqual(await brain.exited, 0);
  assert.match(brain.errors, /8\.8\.8\.8 不是内网地址，任务页只能在内网地址上监听/);
});
