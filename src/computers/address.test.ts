// The address of the entry when the service runs in the virtual machine of a Mac or Windows computer (D-122): colleagues
// use the address of the computer outside, which forwards to 127.0.0.1 here. The virtual machine's own address looks
// internal too, so using that one gives no error, only a command that does not work.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Card } from '../contracts/index.ts';
import { insideAddresses, listenAt, ownAddresses } from './address.ts';
import { createComputers } from './computers.ts';

/** An address this machine does not have, as in the real thing. */
const COMPUTER = '10.9.8.7';
const PORT = 21743;
let dir = '';
const say = (text: string) => writeFileSync(join(dir, 'outside.json'), text);

beforeEach(() => {
  dir = mkdtempSync(join(homedir(), '.th-vm-'));
  process.env.TH_OUTSIDE = join(dir, 'outside.json');
});
afterEach(() => {
  delete process.env.TH_OUTSIDE;
  rmSync(dir, { recursive: true });
});

const reached = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const s = connect({ host, port }, () => {
      s.destroy();
      done(true);
    });
    s.on('error', () => done(false));
  });

test('INV-18, INV-20: only internal addresses of the computer outside; without one there is none; a broken file is no reason to use its own', () => {
  assert.deepEqual([insideAddresses(), listenAt(COMPUTER)], [ownAddresses(), COMPUTER], 'directly on Linux');
  say(JSON.stringify({ addresses: ['8.8.8.8', COMPUTER, '0.0.0.0', 'x'], loopback: '192.168.5.2' }));
  assert.deepEqual([insideAddresses(), listenAt(COMPUTER)], [[COMPUTER], '127.0.0.1']);
  say(JSON.stringify({ addresses: [], loopback: '192.168.5.2' }));
  assert.deepEqual(insideAddresses(), []);
  say('{');
  assert.throws(() => insideAddresses());
  assert.throws(() => listenAt(COMPUTER));
});

test('INV-18: the entry listens on 127.0.0.1 only, and the pairing command has the address of the computer outside', {}, async () => {
  say(JSON.stringify({ addresses: [COMPUTER], loopback: '192.168.5.2' }));
  const port = PORT;
  const cards: Card[] = [];
  const computers = createComputers({
    ...{ db: new DatabaseSync(':memory:'), dataDir: dir, host: COMPUTER, port },
    ...{ admins: () => ['feishu:boss'], mayApprove: () => true, log: () => {} },
    tell: async (card) => cards.push(card),
    settle: async (card) => cards.push(card),
  });
  computers.open();
  computers.connect({ channel: 'feishu', id: 'boss', name: '老板' });
  assert.ok(JSON.stringify(cards).includes(`https://${COMPUTER}:${port + 1}/`), JSON.stringify(cards));
  for (let n = 0; n < 100 && !(await reached('127.0.0.1', port + 1)); n++) await delay(100);
  assert.ok(await reached('127.0.0.1', port + 1), 'listening');
  for (const a of ownAddresses()) assert.equal(await reached(a, port + 1), false, a);
  computers.close();
});
