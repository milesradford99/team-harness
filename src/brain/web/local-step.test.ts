// Where the small local model sits in the setup wizard (D-114): it is not the default, it is offered only when no model
// has been configured, and it does not start downloading by itself.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, it } from 'node:test';
import { localModel, localModelRun, Secrets, type Settings, writeSettings } from '../../config/index.ts';
import { openBackground } from '../../executor/index.ts';
import { accountsOf } from './accounts.ts';
import { Form, type Web } from './context.ts';
import { localActs, localLink } from './local-step.ts';
import { modelStep } from './model-step.ts';

let dataDir = '';
let w: Web;
beforeEach(() => {
  dataDir = mkdtempSync(join(homedir(), '.th-p'));
  const state = { dataDir, db: new DatabaseSync(':memory:'), secrets: new Secrets(dataDir) };
  const runner = { start: () => [], stop: () => false, installed: () => true };
  const jobs = openBackground(dataDir, () => ({ probe: [] }));
  w = { state, runner, jobs, fresh: {}, reachable: new Map(), screens: new Map(), prompts: new Map() };
});
afterEach(() => {
  w.state.db.close();
  rmSync(dataDir, { recursive: true });
});
const open = async (q: string) => {
  const s = await modelStep(w, { q: new URLSearchParams(q), keep: {}, origin: 'http://127.0.0.1:1' });
  return s?.body.text ?? '';
};
const save = (s: object) => writeSettings(dataDir, { channel: 'terminal', ...s } as unknown as Settings);
const KEYED = {
  accounts: { model: { type: 'key', name: 'A', url: 'https://api.example.com', auth: 'bearer' } },
  model: { account: 'model', name: 'm' },
};

it('the model step still asks for an API key, with the small model as a link below; following it explains first and starts nothing', async () => {
  const page = await open('');
  assert.match(page, /action="do\/model-save"/);
  assert.match(page, /没有 API Key？先用本地小模型体验/);
  await open('with=local');
  assert.equal(w.local, undefined);
});

it('not offered once a model has been configured', () => {
  save(KEYED);
  assert.equal(localLink(w), false);
});

it('not available with a network line on: requests cannot reach this machine', async () => {
  save({ ...KEYED, line: { proxy: 'http://127.0.0.1:9', exit: { ip: '203.0.113.7', region: 'US' } } });
  const r = await localActs['local-start']?.(w, new Form(''), '');
  assert.ok(r?.bad);
  assert.equal(w.local, undefined);
});

it('the file cannot be deleted while a bot uses it; it can after switching', async () => {
  const home = localModel.homeOf(dataDir);
  mkdirSync(home, { recursive: true });
  localModelRun.saveLocal(dataDir, { account: 'model', port: 1 });
  save(KEYED);
  const remove = () => localActs['local-remove']?.(w, new Form(''), '');
  assert.match((await remove())?.bad ?? '', /仍有机器人在使用/);
  assert.equal(existsSync(home), true);
  save({
    ...KEYED,
    accounts: { ...KEYED.accounts, 'model-00000000000000a1': { ...KEYED.accounts.model, name: '本地小模型' } },
  });
  localModelRun.saveLocal(dataDir, { account: 'model-00000000000000a1', port: 1 });
  assert.ok((await remove())?.good);
  assert.equal(existsSync(home), false);
  assert.deepEqual(Object.keys(accountsOf(w)), ['model'], 'its account goes too, and nothing else changes');
});
