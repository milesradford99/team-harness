// The rules of the beginner tour (D-115): progress is read from the records and moves on by itself; steps can be
// skipped or done out of order, and the tour can end at any time; people who already use the product are left alone.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, it } from 'node:test';
import { localModel, localModelRun, Secrets, type Settings, writeSettings } from '../../../config/index.ts';
import { openBackground } from '../../../executor/index.ts';
import { latestNote } from '../../../memory/index.ts';
import { SessionStore } from '../../../session/index.ts';
import { Form, mark, settingsOf, type Visit, type Web } from '../context.ts';
import { schedulesOf, turnsOf } from '../data.ts';
import { adoptOld, after } from '../guide.ts';
import { startActs } from '../start-step.ts';
import { settingsPage } from './settings.ts';
import { tourActs, tourCard, tourPage, tourPart } from './tour.ts';

let dataDir = '';
let w: Web;
beforeEach(() => {
  dataDir = mkdtempSync(join(homedir(), '.th-p'));
  const db = new DatabaseSync(':memory:');
  const state = { dataDir, db, secrets: new Secrets(dataDir) };
  const runner = { start: () => [], stop: () => false, installed: () => true };
  const jobs = openBackground(dataDir, () => ({ probe: [] }));
  w = { state, runner, jobs, fresh: {}, reachable: new Map(), screens: new Map(), prompts: new Map() };
  new SessionStore(db);
  latestNote(db);
  db.exec('CREATE TABLE replies (id INTEGER PRIMARY KEY, view_json TEXT)');
  const live = { channel: 'feishu', feishu: { appId: 'cli_00000000000000a1' }, modelUrl: '', direct: {} };
  writeSettings(dataDir, { ...live, harness: 'team-harness://harness' } as unknown as Settings);
});
afterEach(() => {
  w.state.db.close();
  rmSync(dataDir, { recursive: true });
});

const run = (sql: string, ...values: (string | number)[]) => w.state.db.prepare(sql).run(...values);
/**
 * A finished turn. No topic means the main chat, handled by the front desk; from is how it started, and none means a
 * person said it.
 */
let last = 0;
function turn(o: { topic?: string; from?: string; who?: string; status?: string; answer?: string } = {}) {
  const id = ++last;
  const thread = { space: 'oc_1', thread: o.topic ?? '' };
  const key = `feishu:oc_1:${o.topic ?? 'front'}`;
  run('INSERT OR IGNORE INTO topics (thread_key, session_key) VALUES (?, ?)', key, key);
  run(
    'INSERT INTO turns (id, thread_key, message_id, thread_json, commander_json, prompt, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ...([id, key, `${o.from ?? 'om_'}${id}`, JSON.stringify(thread)] as const),
    ...([JSON.stringify({ channel: 'feishu', id: o.who ?? 'on_1', name: '林晓' }), '做', o.status ?? 'done'] as const),
  );
  run('INSERT INTO replies VALUES (?, ?)', id, JSON.stringify({ answer: o.answer ?? '好了', waits: [] }));
}
const visit = (q = ''): Visit => ({ q: new URLSearchParams(q), keep: {}, origin: 'http://127.0.0.1:1' });
const words = (text: string) =>
  text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Whether the overview shows the card. */
const shown = () => tourCard(w, turnsOf(w)) !== false;
/** Every step of the setup wizard is done. */
const installed = () => {
  for (const id of ['machine', 'model', 'feishu', 'start']) mark(w, `skip:${id}`, '1');
};
const press = (act: string, form = '') => tourActs[act]?.(w, new Form(form), '');
const settings = async () => words((await settingsPage(w, visit()))?.body.text ?? '');
/** Which step it is on now. */
const at = async (q = '') => /tour\?now=(\w+)/.exec((await tourPage(w, visit(q)))?.body.text ?? '')?.[1];

it('finishing a step in Feishu moves on to the next; the tour goes away when all are done', async () => {
  turn({ topic: 'hello' });
  startActs.finish?.(w, new Form(''), '');
  assert.equal(shown(), true, 'starts at the tour after installation');
  assert.equal(await at(), 'task', 'the first message said during installation does not count');
  turn();
  turn({ topic: 'a', from: 'task:', status: 'running' });
  assert.equal(await at(), 'task', 'not finished yet');
  assert.ok(!('go' in (await tourPart(w, visit('now=task')))));
  run("UPDATE turns SET status = 'done'");
  assert.deepEqual(await tourPart(w, visit('now=task')), { go: 'tour', good: '已完成：交给机器人一个任务。' });
  turn({ topic: 'a', from: 'wake:' });
  assert.equal(await at(), 'topic', 'it carried on by itself; nobody added anything');
  turn({ topic: 'a', from: 'forward:' });
  assert.equal(await at(), 'note', 'a message in the main chat that was passed to a task counts too');
  const note = "INSERT INTO memory_notes (path, author_json, hash) VALUES (?, '{}', 'h')";
  run(note, 'a.md');
  assert.equal(await at(), 'code');
  press('tour-skip', 'id=code');
  assert.equal(await at(), 'change');
  assert.match(words((await tourPage(w, visit()))?.body.text ?? ''), /需要先接入代码仓库。 前往接入/);
  turn({ topic: 'b', answer: '已提交 https://gitlab.example.com/a/b/-/merge_requests/3' });
  assert.equal(await at(), 'schedule');
  press('tour-skip', 'id=schedule');
  assert.equal(await at(), 'people');
  turn({ who: 'on_2' });
  assert.equal(shown(), false, 'disappears by itself when done');
  assert.equal(await at(), undefined);
  assert.match(words((await tourPage(w, visit()))?.body.text ?? ''), /教程已完成/);
});

it('can be closed; trying it again from General settings starts over, earlier work does not count, and colleagues already using it need no new invitation', async () => {
  startActs.finish?.(w, new Form(''), '');
  turn({ topic: 'a' });
  turn({ topic: 'a' });
  run("INSERT INTO memory_notes (path, author_json, hash) VALUES ('a.md', '{}', 'h')");
  turn({ who: 'on_2' });
  press('tour-skip', 'id=code');
  assert.equal(await at(), 'change');
  press('tour-end');
  assert.equal(shown(), false);
  installed();
  assert.equal(after(w, 'code'), './');
  assert.equal(await at(), undefined);
  assert.match(await settings(), /新手教程 在飞书中逐步体验主要用法。 重新体验/);
  press('tour-start');
  assert.equal(shown(), true);
  assert.equal(await at(), 'task');
  assert.match(await settings(), /新手教程 在飞书中逐步体验主要用法。 继续/);
  turn({ topic: 'b' });
  assert.equal(await at(), 'topic');
  turn({ topic: 'b' });
  assert.equal(await at(), 'note', 'earlier notes do not count');
  for (const id of ['note', 'code', 'change', 'schedule']) press('tour-skip', `id=${id}`);
  assert.equal(shown(), false);
});

it('a failure says why, and so does something finished that does not count for this step, so nobody waits forever; nothing from before this step is mentioned', async () => {
  startActs.finish?.(w, new Form(''), '');
  const page = async () => words((await tourPage(w, visit('step=note')))?.body.text ?? '');
  turn({ topic: 'a', status: 'failed' });
  assert.match(await page(), /等待完成/);
  assert.doesNotMatch(await page(), /本地小模型/, 'people using their own model are not told to change it');
  const { direct: _, ...rest } = settingsOf(w) as Settings;
  const small = { type: 'key', name: '本地小模型', url: 'http://127.0.0.1:1', auth: 'x-api-key' };
  writeSettings(dataDir, {
    ...rest,
    accounts: { model: small },
    model: { account: 'model', name: 'm' },
  } as unknown as Settings);
  mkdirSync(localModel.homeOf(dataDir));
  localModelRun.saveLocal(dataDir, { account: 'model', port: 1 });
  assert.match(await page(), /本地小模型往往无法完成这一步/);
  turn({ topic: 'b', status: 'running' });
  assert.match(await page(), /已收到，正在执行/);
  turn({ topic: 'c', status: 'failed' });
  assert.match(await page(), /任务执行失败/);
  turn({ topic: 'd' });
  assert.match(await page(), /任务已结束，这一步尚未完成/);
});

it('steps that need more than an answer say what they are waiting for, and do not treat a task that just ended as failed', async () => {
  startActs.finish?.(w, new Form(''), '');
  const page = async (id: string) => words((await tourPage(w, visit(`step=${id}`)))?.body.text ?? '');
  for (const id of ['note', 'code', 'change']) {
    writeSettings(dataDir, { ...settingsOf(w), harness: undefined } as unknown as Settings);
    await page(id);
    turn({ topic: 'a' });
    assert.match(await page(id), /等待配置完成/);
  }
  installed();
  assert.equal(after(w, 'code'), 'tour', 'back to the tour after configuring');
  await page('people');
  turn({ topic: 'a' });
  assert.match(await page('people'), /等待同事的第一个任务完成/);
  turn({ topic: 'b', who: 'on_2', status: 'failed' });
  assert.match(await page('people'), /任务执行失败/, "a colleague's attempt failed, with the reason");
  await page('schedule');
  turn({ topic: 'auto', from: 'schedule:' });
  assert.match(await page('schedule'), /等待完成/, 'a scheduled task running by itself does not count');
  const thread = { channel: 'feishu', space: 'oc_1', thread: '' };
  const owner = { channel: 'feishu', id: 'on_1', name: '林晓' };
  const { id } = schedulesOf(w).add({ state: 'draft', owner, home: thread, fails: 0, createdAt: 0 });
  turn();
  assert.match(await page('schedule'), /在飞书的确认卡片上核对后点击“确认”/);
  schedulesOf(w).set(id, { state: 'deleted' });
  assert.match(await page('schedule'), /这一步尚未完成/, 'cancelled, so no more waiting');
});

it('for people who open the admin console before saying anything, the first task still counts; without a group, a private chat works', async () => {
  startActs.finish?.(w, new Form(''), '');
  mark(w, 'setup-group', '-');
  assert.match(
    words((await tourPage(w, visit()))?.body.text ?? ''),
    /在飞书中私聊 机器人 发送消息 发送： 写一个小脚本/,
  );
  turn({ topic: 'a' });
  assert.equal(await at(), 'topic');
});

it('people who used the product before the update, or only in the terminal, do not see the tour', () => {
  turn();
  adoptOld(w);
  assert.equal(shown(), false);
  // Anyone who wants it can open it from the settings.
  writeSettings(dataDir, { channel: 'terminal', modelUrl: '', direct: {} } as unknown as Settings);
  startActs.finish?.(w, new Form(''), '');
  assert.equal(shown(), false);
});
