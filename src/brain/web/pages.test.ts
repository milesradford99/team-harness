// D-64: the rules behind the console pages: which step to open, what To do lists, and how an approval result reads.
// Pages are computed directly, with no server.
// Whether pages open is in test/contracts/console-pages.test.ts; whether buttons really change settings is in the
// scenario test setup-guide.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, it } from 'node:test';
import { ComputerStore } from '../../computers/index.ts';
import { type Check, Secrets, type Settings, writeSettings } from '../../config/index.ts';
import type { PlanLimit } from '../../contracts/index.ts';
import { openBackground } from '../../executor/index.ts';
import { createSystems, presetSystem } from '../../gateway/index.ts';
import { Grants, type PastTicket } from '../../policy/index.ts';
import type { PastTurn } from '../../session/index.ts';
import { noteSpent } from '../account-state.ts';
import { Drafts } from '../drafts.ts';
import { followLocalClicks } from '../local-clicks.ts';
import { startPulse } from '../pulse.ts';
import { draftPage } from './console/access-draft.ts';
import { Names } from './console/parts.ts';
import { pendingActs, pendingOf } from './console/pending.ts';
import { environment, todosOf } from './console/todos.ts';
import { decision } from './console/turns.ts';
import { type Act, type FeishuJob, Form, mark, type Visit, type Web } from './context.ts';
import { historyOf, membersOf } from './data.ts';
import { waitingFor } from './feishu-link.ts';
import { planOf } from './repos.ts';
import { find } from './routes.ts';
import { byHandActs, carryOn } from './setup-run.ts';
import { alive } from './start-step.ts';

let dataDir = '';
let w: Web;
beforeEach(() => {
  // The data directory cannot be under /tmp, where the wizard would stop at the environment step.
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
const visit = (q = ''): Visit => ({ q: new URLSearchParams(q), keep: {}, origin: 'http://127.0.0.1:1' });
/** Keep only the text. */
const words = (html: { text: string } | undefined) =>
  html?.text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

it('wizard: until the model works, later steps lead back to it and say why; once it works they open; after installation each setting changes on its own', async () => {
  writeSettings(dataDir, { channel: 'terminal', modelUrl: '', direct: {} } as unknown as Settings);
  const go = async (path: string) => {
    const seen = await find(w, path, visit());
    return seen && 'go' in seen ? seen : seen?.at;
  };
  // Do not open the Feishu step: it would really ask Feishu for a link.
  const back = { go: 'guide/model', why: '请先完成模型配置，再进行后面的步骤。' };
  assert.deepEqual(await go('guide/harness'), back);
  assert.equal(await go('guide/line'), 'guide/line', 'the network line can be set up before the model');
  mark(w, 'model-ok', '1');
  assert.equal(await go('guide/harness'), 'guide/harness');
  mark(w, 'model-ok', undefined);
  mark(w, 'finished', '1');
  assert.equal(await go('guide/harness'), 'guide/harness');
});

it('started by hand in a terminal: the page stays while the service is down and moves on once it is up', () => {
  const next = () => (alive(w, visit()) as { go?: string }).go;
  assert.equal(next(), undefined);
  const stop = startPulse(w.state.db, () => true);
  assert.equal(next(), 'guide/start');
  stop();
  assert.equal(next(), undefined);
});

it('D-113: when someone chose to start the service themselves, it is not installed for them; after installation, an old page left open cannot start the service or create a group', async () => {
  writeSettings(dataDir, { ...LIVE, direct: {}, harness: 'team-harness://harness' } as unknown as Settings);
  let started = 0;
  w.runner.start = () => {
    started++;
    throw new Error('cannot install');
  };
  const settled = async () => {
    while (w.setup?.running) await new Promise((r) => setTimeout(r, 5));
  };
  const failedAt = () => w.setup?.failed?.at;
  byHandActs['setup-service']?.(w, new Form('by=hand'), '');
  carryOn(w);
  await settled();
  assert.deepEqual([started, w.setup?.failed], [0, undefined]);
  byHandActs['setup-service']?.(w, new Form('by=auto'), '');
  for (let i = 0; i < 2; i++) {
    carryOn(w);
    await settled();
  }
  assert.deepEqual(
    [started, w.setup?.failed],
    [1, { at: 'service', why: 'cannot install' }],
    'stops when installation fails instead of trying again and again',
  );
  // The service is up but not connected to Feishu yet, so wait for the connection before creating a group.
  let stop = () => {};
  w.runner.start = () => {
    const says = (online: boolean) => () => {
      stop();
      stop = startPulse(w.state.db, () => online);
    };
    setTimeout(says(false), 10);
    setTimeout(says(true), 700);
    return [];
  };
  w.setup = undefined;
  carryOn(w);
  await settled();
  stop();
  assert.equal(failedAt(), 'group');
  mark(w, 'finished', '1');
  w.setup = undefined;
  carryOn(w);
  assert.equal(w.setup, undefined);
});

it('the overview lists only environment problems that must be fixed and that the program cannot fix; warnings and one-click repairs are left out', () => {
  const list: Check[] = [
    { level: 'ok', text: '没问题的' },
    { level: 'warn', text: '要知道的' },
    { level: 'fail', text: '能修的', repair: { what: '', root: false, script: '' } as Check['repair'] & object },
    { level: 'fail', text: '修不了的', fix: '换一台机器' },
  ];
  w.computer = { at: Date.now(), sandboxed: true, list };
  const rows = environment(w).map(words);
  assert.equal(rows.length, 1);
  assert.match(rows[0] ?? '', /修不了的 换一台机器/);
});

/** A task that has not started, and what its card says it is waiting for. */
function heldTurn(id: number, wait: string, title = ''): PastTurn {
  w.state.db.exec('CREATE TABLE IF NOT EXISTS replies (id INTEGER PRIMARY KEY, view_json TEXT)');
  w.state.db
    .prepare('INSERT INTO replies VALUES (?, ?)')
    .run(id, JSON.stringify({ answer: '', waits: [{ id: wait, title }] }));
  const commander = { channel: 'feishu', id: 'on_1', name: '林晓' };
  const at = new Date().toISOString();
  return {
    ...{ id, replyId: id, status: 'held', commander, group: 'feishu:oc_1', prompt: '看下日志', createdAt: at },
    ...{ threadKey: 'feishu:oc_1:t', sessionKey: 's1', agent: 'claude-code', front: false, origin: '' },
  } as unknown as PastTurn;
}
const LIVE = { channel: 'feishu', feishu: { appId: 'cli_00000000000000a1' }, modelUrl: '' };
const now = (turns: PastTurn[] = []) => todosOf(w, turns, new Names(w)).now.map((x) => words(x) ?? '');

it('tasks that have not started are listed by what they wait for: a group to be enabled gets an Enable button, a computer owner is named without a button; once the group was enabled it is not asked again', () => {
  writeSettings(dataDir, { ...LIVE, direct: {} } as unknown as Settings);
  const owner = heldTurn(1, 'use:computer:s1', '等待 李雷 允许使用电脑');
  const group = heldTurn(2, 'open:feishu:oc_1');
  const has = (what: RegExp) => now([owner, group]).filter((r) => what.test(r)).length;
  assert.equal(has(/申请启用 1 个任务等待执行/), 1);
  assert.equal(has(/等待 李雷 允许使用电脑.*仅电脑的主人可以在飞书中确认 查看任务$/), 1);
  assert.equal(pendingOf(w, [owner, group]).length, 0, 'an admin cannot click for them');
  new Grants(w.state.db, 'cli:t').open('feishu:oc_1');
  assert.equal(has(/申请启用/), 0, 'already carrying on, so no more nudging');
  const member = heldTurn(3, 'use:feishu:on_1');
  assert.equal(pendingOf(w, [member]).length, 1);
  new Grants(w.state.db, 'cli:t').setUser('feishu:on_1', true);
  assert.equal(
    pendingOf(w, [member]).length,
    0,
    'authorized on the Members page but not picked up by the service yet: no nudging either',
  );
});

it('requests to connect a computer, and quotas that ran out with another account available, are handled right on the overview; without computers enabled they are not listed', async () => {
  const direct = { account: 'claude', model: 'claude-sonnet-5-5', spares: ['claude-00000000000000b2'] };
  const accounts = Object.fromEntries(
    [direct.account, ...direct.spares].map((id) => [id, { type: 'claude', name: id }]),
  );
  const save = (more: object) => writeSettings(dataDir, { ...LIVE, accounts, direct, ...more } as unknown as Settings);
  save({});
  const people = new ComputerStore(w.state.db);
  people.permit('feishu:on_1', '林晓', 'asked', 'feishu:on_1');
  const has = (what: RegExp) => now().filter((r) => what.test(r)).length;
  assert.equal(has(/申请连接自己的电脑/), 0);
  save({ computers: { listen: '10.0.0.1', port: 7443 } });
  assert.equal(has(/林晓 申请连接自己的电脑 .*批准 拒绝$/), 1);
  const form = (button: string) => ({ get: (k: string) => (k === 'card' ? 'computer:allow:feishu:on_1' : button) });
  const press = (button: string) => pendingActs.decide?.(w, form(button) as Parameters<Act>[1], undefined as never);
  assert.match(JSON.stringify(await press('no')), /已提交“拒绝”，服务启动后处理/);
  assert.equal(has(/已提交“拒绝”，服务启动后处理/), 1, 'stays there until handled');
  people.permit('feishu:on_1', '林晓', 'allowed', 'feishu:on_ops');
  assert.match(JSON.stringify(await press('yes')), /该事项已处理/);

  assert.equal(has(/额度已用完/), 0);
  noteSpent(w.state.db, 'claude', '', '额度已用完', { resetsAt: Date.now() + 3_600_000 } as PlanLimit);
  assert.equal(has(/的账号额度已用完 .*切换后任务立即继续.*切换到/), 1);
});

it('the configuration has its own page with every change to approve, then leads to External tools; a handled one cannot be opened again', async () => {
  const drafts = new Drafts(w.state.db, w.state.secrets);
  w.state.secrets.set({ name: 'gitlab' }, 'x');
  const config = presetSystem('gitlab', { key: 'gitlab', resources: ['acme/refund'] });
  drafts.check([{ path: 'access/gitlab.json', content: JSON.stringify(config) }]);
  const [item] = pendingOf(w, []);
  assert.ok(item);
  const page = () => words(draftPage(w, item.card.id.replace('draft:', ''))?.body);
  assert.match(page() ?? '', /全部改动（.*acme\/refund.*批准.*拒绝/);
  const stops = [
    startPulse(w.state.db, () => true),
    followLocalClicks(w.state.db, (c) => drafts.press(c.card, c.button, c.by) ?? { ok: false, text: '' }, assert.fail),
  ];
  const form = { get: (k: string) => (k === 'card' ? item.card.id : 'apply') } as Parameters<Act>[1];
  const done = await pendingActs.decide?.(w, form, undefined as never);
  for (const stop of stops) stop();
  assert.deepEqual(done, { good: '已生效。', go: 'connections' });
  assert.ok(createSystems(w.state.db).get('gitlab'));
  assert.equal(page(), undefined);
});

it('approval requests state the result: once only, permanent, granted to a role group, rejected; unanswered ones are either waiting or expired', () => {
  const who = { channel: 'feishu', id: 'on_1', name: '林晓' };
  const says = (t: Partial<PastTicket>) => words(decision(new Names(w), { createdAt: Date.now(), ...t } as PastTicket));
  assert.match(says({ choice: 'once', decidedBy: who }) ?? '', /^已批准，仅本次/);
  assert.match(says({ choice: 'person', decidedBy: who }) ?? '', /^已批准，长期有效/);
  assert.match(says({ choice: 'role:backend', decidedBy: who }) ?? '', /^已批准，backend 组长期有效/);
  assert.match(says({ choice: 'job', decidedBy: who }) ?? '', /^已批准，该定时任务长期有效/);
  assert.match(says({ choice: 'reject', decidedBy: who }) ?? '', /^已拒绝/);
  assert.equal(says({ status: 'waiting' }), '待审批');
  assert.equal(
    says({ status: 'waiting', createdAt: Date.now() - 6 * 24 * 3_600_000 }),
    '待审批',
    'can be approved within 7 days',
  );
  assert.equal(says({ status: 'waiting', createdAt: Date.now() - 8 * 24 * 3_600_000 }), '已过期');
});

it('editing a code platform keeps a self-hosted address; the official site is not shown as an internal address', () => {
  const connect = (hosts?: string[]) => {
    const o = { key: 'gitlab', resources: ['a/b'], ...(hosts ? { hosts } : {}) };
    createSystems(w.state.db).connect(presetSystem('gitlab', o), 'cli:t');
    return planOf(w, 'gitlab');
  };
  assert.equal(planOf(w, 'gitlab'), undefined, 'never connected');
  w.state.secrets.set({ name: 'gitlab' }, 'x');
  const own = connect(['git.corp.test', '10.0.0.5:443']);
  assert.deepEqual([own?.host, own?.address], ['git.corp.test', '10.0.0.5:443']);
  assert.deepEqual([connect()?.host, connect()?.address], ['gitlab.com', undefined]);
});

it('waiting for confirmation in Feishu: carries on only for the same app with a live link; an error or a different app asks for a new link', () => {
  const job = (o: Partial<FeishuJob> = {}): FeishuJob => ({ appId: 'cli_a', stop: new AbortController(), ...o });
  const link = (ms: number) => ({ link: { url: '', until: Date.now() + ms } });
  assert.ok(waitingFor(job(), 'cli_a'), 'the link has not arrived yet');
  assert.ok(waitingFor(job(link(60_000)), 'cli_a'));
  assert.ok(!waitingFor(job(link(-1)), 'cli_a'));
  assert.ok(!waitingFor(job({ problem: '出错了' }), 'cli_a'));
  assert.ok(!waitingFor(job(), 'cli_b'));
  assert.ok(!waitingFor(undefined, undefined), 'nothing is waiting, so creating an app starts waiting too');
});

it('a scheduled task with an approved write is not a member and cannot be picked when granting access', () => {
  const history = historyOf(w);
  history.remember('feishu:on_1', '林晓');
  history.remember('job:3.1', '每日提交汇总');
  assert.deepEqual(
    membersOf(w).map((m) => m.name),
    ['林晓'],
  );
});
