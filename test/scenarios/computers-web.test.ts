// The members' computers page of the admin console (D-85): it can be enabled only on an internal address of this
// server, not another one (INV-18); unpairing and withdrawing access are written to the table the service watches,
// which disconnects within two seconds (the disconnect itself is tested in computers.test.ts).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { ComputerStore, certify, insideAddresses } from '../../src/computers/index.ts';
import { readSettings } from '../../src/config/index.ts';
import type { Identity } from '../../src/contracts/index.ts';
import { CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const bob: Identity = { channel: 'terminal', id: 'pm-bob', name: 'pm-bob' };
const here = insideAddresses()[0] ?? '';
/** Some containers have only public addresses, where the page does not offer to enable it. */
const outside = !here;
const lab = new Lab([], { inMemory: true });
let [web, dataDir]: [WebClient, string] = [undefined as unknown as WebClient, ''];
let store: ComputerStore;

before(async () => {
  dataDir = lab.dir('pc-');
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9' });
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec(`CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1')`);
  store = new ComputerStore(db);
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
});
after(async () => {
  await web?.stop();
  await lab.close();
});

const on = () => readSettings(dataDir)?.computers;

test('INV-18: enabling accepts only an internal address of this server and does not save another; disabling turns it off', {
  skip: outside,
}, async () => {
  assert.match(text((await web.open('computers')).body), /连接入口.*启用/);
  for (const listen of ['0.0.0.0', '8.8.8.8', '127.0.0.1', '']) {
    await web.press('computers-on', { listen, port: '7443' });
    assert.equal(on(), undefined, listen);
  }
  await web.press('computers-on', { listen: here, port: '7443' });
  assert.deepEqual(on(), { listen: here, port: 7443 });
  assert.match(text((await web.open('computers')).body), /端口 7443 、 7444/);
  await web.press('computers-off');
  assert.equal(on(), undefined);
});

test("shows who paired which computer; can unpair one, or withdraw a person's access", async () => {
  store.permit('terminal:pm-bob', 'pm-bob', 'allowed', 'terminal:ops-carol');
  const [a, b] = ['办公室的 Mac', '家里的 Windows'].map((name) =>
    store.add(bob, { name, system: 'macOS', cert: certify(name).cert }),
  );
  assert.match(text((await web.open('computers')).body), /pm-bob 办公室的 Mac.*家里的 Windows.*ops-carol/);
  await web.press('computer-drop', { id: a?.id ?? '' });
  assert.deepEqual(
    store.all().map((c) => c.id),
    [b?.id],
  );
  await web.press('computer-revoke', { who: 'terminal:pm-bob' });
  assert.deepEqual([store.all(), store.people()], [[], []]);
});

test('can be enabled even when every bot is direct (D-95); with only Pi in the sandbox, it says why not', {
  skip: outside,
}, async () => {
  const page = async (o: object) => {
    configure(dataDir, { modelUrl: '', ...o });
    return text((await web.open('computers')).body);
  };
  const boxed = await page({ modelUrl: 'http://127.0.0.1:9', agent: 'pi' });
  assert.match(boxed, /沙箱模式下的 Pi 不支持连接成员的电脑/);
  for (const agent of ['claude-code', 'pi']) {
    assert.match(await page({ agent, direct: {} }), /连接入口.*启用/, agent);
    await web.press('computers-on', { listen: here, port: '7443' });
    assert.deepEqual(on(), { listen: here, port: 7443 });
    await web.press('computers-off');
  }
});
