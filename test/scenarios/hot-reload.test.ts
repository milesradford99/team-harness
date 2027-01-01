// Acceptance (D-109, INV-19, INV-12): changing the configuration while the service runs applies without a restart. The
// service, sandbox and Claude Code are real; Feishu and the model are mocks.
// The configuration is written straight to config.json and secrets.json, the same path as the web page, commands and
// edits by hand.
// - changing the account and model: a running task finishes as before, new ones use only the new address and key, and
//   conversations carry on;
// - adding and deleting bots: a new one works at once, and a deleted one finishes its tasks and accepts no more;
// - switching between sandbox and direct mode: people without authorization lose access at once;
// - a change that cannot be applied (wrong App Secret, broken configuration) leaves the old one running, and recovers
//   by itself once corrected;
// - a time zone chosen for the service is what agents and the service use from the next turn on (D-129);
// - the ports of the task page and members' computers open and close on demand.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { Applied } from '../../src/brain/index.ts';
import { feishuKey, readSettings, type Settings, writeSettings } from '../../src/config/index.ts';
import { Grants } from '../../src/policy/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, keyAccount, NODE_ARGS, until } from '../support/brain.ts';
import { appliedOf, bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockModel } from '../support/mock-model.ts';
import { testPort } from '../support/ports.ts';

const CHAT = 'oc_order_team';
const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '省钱助手' };
const OTHER = 'model-00000000000000b2';
const KEYS = { first: 'sk-first', other: 'sk-other' };

const lab = new Lab();
/** Another model service. */
const other = new MockModel(lab.scripts);
let otherUrl = '';
let feishu: MockFeishu;
let brain: BrainProcess;
let dataDir = '';
let env: Record<string, string> = {};

const ask = (user: string, text: string, bot = APP_ID, threadId?: string) =>
  feishu.say({ chat: CHAT, user, text, mention: true, bots: [bot], ...(threadId ? { threadId } : {}) }).message
    .thread_id as string;
const shows = (topic: string, want: RegExp) =>
  until(
    () => feishu.readable(topic).some((c) => want.test(c)),
    60_000,
    () => `卡片写着 ${want}：\n${feishu.readable(topic).join('\n')}\n${brain.errors}`,
  );
const asked = (m: MockModel, words: string) => m.requests.filter((r) => r.raw?.includes(words)).length;

const applied = () => appliedOf(dataDir);
const settled = (state: Applied['state']) =>
  until(
    () => applied().state === state,
    30_000,
    () => `配置的状态是 ${state}，现在：${JSON.stringify(applied())}\n${brain.errors}`,
  );
/** Changes the configuration and waits for the service to use it. */
async function change(patch: { [K in keyof Settings]?: Settings[K] | undefined }) {
  writeSettings(dataDir, { ...readSettings(dataDir), ...patch } as Settings);
  await settled('ok');
}
const helper = () => ({
  ...{ name: HELPER.name, feishu: { appId: HELPER.id, domain: feishu.url } },
  model: { account: OTHER, name: 'claude-haiku-5-5' },
});
const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect(port, '127.0.0.1');
    s.on('connect', () => resolve(true)).on('error', () => resolve(false));
    s.on('connect', () => s.destroy());
  });

before(async () => {
  await lab.start();
  otherUrl = await other.start();
  [lab.mock.key, other.key] = [KEYS.first, KEYS.other];
  lab.scripts.slow = bash('sleep 8; echo ok', '慢慢查完了');
});

beforeEach(async () => {
  await lab.killBrains();
  feishu?.close();
  feishu = await MockFeishu.start();
  feishu.addApp(HELPER);
  feishu.members.set(CHAT, [
    ['ou_pm', '小王'],
    ['ou_ops', '张姐'],
  ]);
  dataDir = lab.dir('hr-');
  const secrets = { feishu: APP_SECRET, model: KEYS.first, [OTHER]: KEYS.other, [feishuKey(HELPER.id)]: HELPER.secret };
  writeSecrets(dataDir, secrets);
  setupAccess(dataDir, [], ['admin add feishu:on_ops', `open feishu:${CHAT}`]);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  new Grants(db, 'test').useBot(`feishu:${CHAT}`, HELPER.id, true);
  db.close();
  env = {
    ...{ HOME: lab.dir('home-'), PATH: agentPath(lab) },
    ...{ ANTHROPIC_BASE_URL: otherUrl, ANTHROPIC_API_KEY: KEYS.other },
  };
  brain = lab.brain({
    dataDir,
    settings: {
      accounts: { [OTHER]: keyAccount(otherUrl, '另一家') },
      feishu: { appId: APP_ID, domain: feishu.url },
    },
    env,
  });
  await until(
    () => feishu.connections === 1,
    30_000,
    () => `连上飞书\n${brain.errors}`,
  );
  await settled('ok');
});

after(async () => {
  await lab.close();
  await other.stop();
  feishu?.close();
});

describe('changing the configuration while the service runs', {
  timeout: 600_000,
}, () => {
  it('INV-19: after changing the account and model, a task in progress finishes with the old one; later ones go only to the new provider with only the new key, and conversations carry on', async () => {
    const topic = ask('ou_pm', '慢慢查 SCRIPT:slow');
    await until(() => asked(lab.mock, '慢慢查') > 0, 60_000, 'starts working');
    await change({ timezone: 'Asia/Tokyo' });
    assert.deepEqual((applied() as { busy: string[] }).busy, [], 'D-129: a time zone alone replaces no executor');
    await change({ timezone: undefined, model: { account: OTHER, name: 'claude-haiku-5-5' } });
    assert.deepEqual((applied() as { busy: string[] }).busy, ['model'], 'a task still uses the old account');

    const next = ask('ou_pm', '换了以后的新问题');
    await shows(next, /收到「/);
    assert.deepEqual([asked(lab.mock, '换了以后'), asked(other, '换了以后') > 0], [0, true]);
    await shows(topic, /慢慢查完了/);
    assert.equal(asked(other, '慢慢查'), 0, 'the one in progress did not go to the new provider');
    await until(() => !(applied() as { busy: string[] }).busy.length, 10_000, 'nobody uses the old account any more');

    const before = lab.mock.requests.length;
    ask('ou_pm', '接着问', APP_ID, topic);
    await shows(topic, /这是我们的第 2 轮对话/);
    assert.equal(lab.mock.requests.length, before, 'the old provider gets no more requests');
    // The mock model refuses requests with the wrong key and records them in refused.
    assert.deepEqual([lab.mock.refused, other.refused], [[], []]);
  });

  it('a new bot works at once; a deleted one finishes its tasks and accepts no more, while other bots stay connected', async () => {
    await change({ bots: [helper()] });
    await until(() => feishu.connections === 2, 20_000, 'the new bot connects to Feishu');
    const topic = ask('ou_pm', '新来的慢慢查 SCRIPT:slow', HELPER.id);
    await until(() => asked(other, '新来的慢慢查') > 0, 60_000, 'starts working');
    await change({ bots: undefined });
    await until(() => feishu.connections === 1, 10_000, 'the deleted one is disconnected');
    await shows(topic, /慢慢查完了/);
    await shows(ask('ou_pm', '第一个还在'), /收到「/);
    await change({ bots: [helper()] });
    await until(() => feishu.connections === 2, 20_000, 'added back');
    await shows(ask('ou_pm', '我回来了', HELPER.id), /收到「/);
  });

  it('INV-12: after switching to direct mode, people without authorization lose access at once, and have it again after switching back; D-129: commands agents run go by the chosen time zone in both modes', async () => {
    const { model } = readSettings(dataDir) as Settings;
    const own = spawnSync('date', ['+%z'], { encoding: 'utf8', env: { PATH: process.env.PATH } }).stdout.trim();
    lab.scripts.zone = bash('echo "zone=$(date +%z)"', '看过时间了');
    const zoneIn = async (m: MockModel, words: string) => {
      await shows(ask('ou_ops', `${words} SCRIPT:zone`), /看过时间了/);
      const said = m.requests.filter((r) => r.raw?.includes(words));
      return said.map((r) => /zone=([+-]\d{4})/.exec(r.raw ?? '')?.[1]).find(Boolean);
    };
    await change({ timezone: 'Australia/Eucla' });
    assert.equal(await zoneIn(lab.mock, '沙箱里几点'), '+0845');
    await shows(ask('ou_pm', '沙箱里的'), /收到「/);
    await change({ direct: {}, model: undefined });
    const refused = ask('ou_pm', '直连里的');
    await until(
      () => rows(dataDir, "SELECT 1 FROM turns WHERE status = 'held'").length > 0,
      30_000,
      'waits for an admin to authorize it',
    );
    assert.equal(asked(other, '直连里的'), 0, 'not handed to the agent');
    assert.doesNotMatch(feishu.readable(refused).join('\n'), /收到「/);
    await shows(ask('ou_ops', '管理员直连'), /收到「/);
    assert.ok(asked(other, '管理员直连') > 0, 'it uses the sign-in on this machine');
    assert.equal(await zoneIn(other, '直连里几点'), '+0845');
    await change({ direct: undefined, model, timezone: undefined });
    assert.equal(await zoneIn(lab.mock, '改回来几点'), own);
    await shows(ask('ou_pm', '又回到沙箱'), /收到「/);
    assert.ok(asked(lab.mock, '又回到沙箱') > 0);
  });

  it('a change that cannot be applied leaves the old one running and says why, and recovers by itself once corrected', async () => {
    writeSecrets(dataDir, { feishu: 'wrong-secret' });
    await settled('failed');
    await shows(ask('ou_pm', '密钥错了也能用'), /收到「/);
    writeSecrets(dataDir, { feishu: APP_SECRET });
    await settled('ok');

    const file = join(dataDir, 'config.json');
    const good = readFileSync(file, 'utf8');
    writeFileSync(file, good.replace('"terminal"', '"x"').replace('"feishu",', '"nowhere",'));
    assert.notEqual(readFileSync(file, 'utf8'), good);
    await settled('failed');
    await shows(ask('ou_pm', '写错了也能用'), /收到「/);
    writeFileSync(file, good);
    await settled('ok');
    assert.equal(feishu.connections, 1, 'no extra connection');
  });

  it('several changes during a task: only the last one counts, work in progress is not affected, and a restart makes no difference', async () => {
    const first = (readSettings(dataDir) as Settings).model as NonNullable<Settings['model']>;
    const second = { account: OTHER, name: 'claude-haiku-5-5' };
    const topic = ask('ou_pm', '慢慢查 SCRIPT:slow');
    await until(() => asked(lab.mock, '慢慢查') > 0, 60_000, 'starts working');
    const from = other.requests.length;
    // Goes on changing without waiting for each to apply; spaced apart so that the service sees some of them.
    for (const model of [second, first, second, first, second]) {
      writeSettings(dataDir, { ...(readSettings(dataDir) as Settings), model });
      await new Promise((r) => setTimeout(r, 300));
    }
    await settled('ok');
    await shows(ask('ou_pm', '改完以后问的'), /收到「/);
    assert.deepEqual([asked(lab.mock, '改完以后'), asked(other, '改完以后') > 0], [0, true]);
    await shows(topic, /慢慢查完了/);
    assert.ok(!other.requests.slice(from).some((r) => r.raw?.includes('慢慢查')), 'the one in progress did not switch');
    await until(() => !(applied() as { busy: string[] }).busy.length, 10_000, 'the ones in between are all closed');

    brain.kill();
    await brain.exited;
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir];
    brain = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    await until(() => feishu.connections === 1, 30_000, 'connects to Feishu after the restart');
    await settled('ok');
    await shows(ask('ou_pm', '重启以后问的'), /收到「/);
    assert.deepEqual([asked(lab.mock, '重启以后'), asked(other, '重启以后') > 0], [0, true]);
  });

  it("the entries of the task page and members' computers open and close on demand, and one that needs a restart says why", async () => {
    const closed = async (port: number) => {
      for (let i = 0; i < 30; i++) {
        if (!(await answers(port))) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    for (const entry of ['taskPage', 'computers'] as const) {
      const port = testPort();
      await change({ [entry]: { listen: '127.0.0.1', port } });
      let open = false;
      for (let i = 0; !open && i < 100; i++) {
        open = await answers(port);
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(open, true, `${entry} opened its port\n${brain.errors}`);
      await change({ [entry]: undefined });
      assert.equal(await closed(port), true, `${entry} closed its port`);
    }
    writeSettings(dataDir, { ...(readSettings(dataDir) as Settings), channel: 'terminal' });
    await settled('restart');
    await shows(ask('ou_pm', '重启之前照旧'), /收到「/);
  });
});
