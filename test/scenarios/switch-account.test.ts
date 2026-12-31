// Acceptance (D-105): when a subscription account's quota runs out, a backup account carries on the same conversation.
// Claude Code is real; the model, account service, VPN and ISP are mocks.
// - ask first: admins get a private card without the task's content; before a click, nothing more is requested from the
//   used-up account, new threads and the main chat queue too, and a restart loses nothing;
//   only an admin's click switches, and then every waiting task carries on at once with everything said before;
// - automatic: switches directly; when all are used up it waits without buttons; back on the original account, it uses
//   the latest conversation;
// - admin console: an account can be added only after really asking once, and only from the same provider; after
//   switching the preferred account directly, old threads carry on too.
//
// Needs Linux, git, openssl and the official program (test/support/agents.ts), and cannot run as root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { LineSettings, Settings } from '../../src/config/index.ts';
import { accountHome } from '../../src/executor/index.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, until } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockClaudeLogin } from '../support/mock-claude-login.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { inMemory: true });
const login = new MockClaudeLogin();
const HOUR = 3600_000;
const FIRST = 'claude';
const SPARE = 'claude-00000000000000b2';
const GOOGLE = 'antigravity';
const TOKEN = { [FIRST]: 'sk-ant-oat01-a', [SPARE]: 'sk-ant-oat01-b' };
let line: MockLine;
let env: Record<string, string>;
/** Requests that skip the line end up here. */
const elsewhere: string[] = [];
const other = createServer((c) => {
  c.on('error', () => {}).once('data', (d) => {
    elsewhere.push(/^\S+ (\S+)/.exec(d.toString('latin1'))?.[1] ?? '?');
    c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
});
const { password, ...isp } = ISP;

before(async () => {
  await lab.start('git', 'openssl');
  line = new MockLine(lab.dir('line-'));
  await line.start(lab.modelUrl, await login.start());
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  env = {
    ...{ HOME: lab.dir('home-'), NODE_EXTRA_CA_CERTS: line.caFile, SSL_CERT_FILE: line.caFile },
    ...{ HTTPS_PROXY: `http://127.0.0.1:${(other.address() as AddressInfo).port}`, TH_LOOK_MS: '300' },
  };
});
afterEach(async () => {
  await lab.killBrains();
  lab.mock.plans = {};
  lab.mock.refused.length = 0;
  elsewhere.length = 0;
});
after(async () => {
  login.stop();
  other.close();
  await line.stop();
  await lab.close();
});

/** Two signed-in Claude accounts, with the bot on the network line. */
function dataDirFor(direct: Settings['direct']): string {
  const dataDir = lab.dir('w-');
  const through: LineSettings = {
    ...{ proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
  };
  configure(dataDir, {
    ...{ modelUrl: '', line: through, direct: { account: FIRST, model: 'claude-sonnet-5-5', ...direct } },
    accounts: {
      [FIRST]: { type: 'claude', name: '甲' },
      [SPARE]: { type: 'claude', name: '乙' },
      [GOOGLE]: { type: 'antigravity', name: '丙' },
    },
  });
  writeSecrets(dataDir, { 'line-isp': password });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  for (const [id, accessToken] of Object.entries(TOKEN)) {
    const dir = accountHome(dataDir, id);
    mkdirSync(dir, { mode: 0o700 });
    const claudeAiOauth = {
      ...{ accessToken, refreshToken: 'sk-ant-ort01-mock', expiresAt: Date.now() + 8 * HOUR },
      ...{ scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' },
    };
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth }), { mode: 0o600 });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://model.test' } }));
  }
  return dataDir;
}

const start = (dataDir: string) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, env));
};
const webFor = (dataDir: string) => WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], env);
const runOut = (id: keyof typeof TOKEN, ms = 2 * HOUR) => {
  lab.mock.plans[TOKEN[id] as string] = { used: 1, resets: Date.now() + ms };
};
const refresh = (id: keyof typeof TOKEN) => {
  lab.mock.plans[TOKEN[id] as string] = { used: 0.1, resets: Date.now() + 5 * HOUR };
};
/** The request that asked this: which account it used and what came with it. */
const askedWith = (word: string) => {
  const r = lab.mock.requests.findLast((x) => x.raw?.includes(word) && x.raw.includes('"tools":[{'));
  assert.ok(r?.raw, `asked "${word}"`);
  return { token: r.headers.authorization?.replace(/^Bearer /, ''), raw: r.raw };
};
const dmOf = (b: BrainProcess) => b.output.split('\n').filter((l) => l.startsWith('[私聊 alice] 卡片 account:'));
const answered = (word: string) => new RegExp(`收到「[\\s\\S]*${word}`);

describe('changing to a backup account when the quota runs out', { timeout: 400_000 }, () => {
  it('INV-04, INV-12, INV-16: asks an admin first and switches only after the click; requests nothing from the used-up account while waiting, and a restart loses nothing; carries on the same conversation', async () => {
    const dataDir = dataDirFor({ spares: [SPARE] });
    let b = start(dataDir);
    b.send('/thread one');
    await turn(b, '先记住暗号青苹果');
    runOut(FIRST);
    b.send('看一下翻页');
    await b.waitFor(/Claude 账号的 5 小时额度已用完，等待管理员切换账号，(\d\d-\d\d )?\S+ 恢复后自动继续/);
    await b.waitFor(/\[私聊 alice\] 卡片 account:.*\/click/);
    const card = dmOf(b).join('\n');
    assert.match(card, /账号「甲」：Claude 账号的 5 小时额度已用完，(\d\d-\d\d )?\S+ 恢复/);
    assert.match(card, /等待中的任务：1 个/);
    assert.match(card, /备用账号「乙」：暂无用量数据/);
    assert.doesNotMatch(card, /翻页|青苹果/, "without the task's content");

    // New threads and the main chat queue too, and the used-up account is not asked again.
    const refused = lab.mock.refused.length;
    const requests = lab.mock.requests.length;
    b.send('/thread two');
    b.send('另一件事');
    await b.waitFor(/\[two\] 机器人: .*等待管理员切换账号/);
    b.send('/chat');
    b.send('在吗');
    await b.waitFor(/\[chat\] 机器人: .*等待管理员切换账号/);
    b.send('第二句闲聊');
    await until(
      () => /等待中的任务：4 个/.test(dmOf(b).join('\n')),
      30_000,
      'the number of tasks on the card changes with it',
    );
    assert.equal(lab.mock.refused.length, refused);
    assert.equal(lab.mock.requests.length, requests);

    // Still waiting after a restart, without another card.
    b.kill('SIGTERM');
    await b.exited;
    const id = /卡片 (account:\S+):/.exec(card)?.[1] as string;
    b = start(dataDir);
    await until(() => b.errors.includes('已启动'), 60_000, 'the service starts');
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(lab.mock.refused.length, refused);
    assert.ok(
      dmOf(b).every((l) => l.includes(id)),
      'still the same card',
    );

    const click = `/click ${id} use:${SPARE}`;
    b.send('/as bob');
    b.send(click);
    await b.waitFor(/提示（给 bob）: 未生效：仅管理员可以确认/);
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(lab.mock.requests.length, requests, 'not an admin, so the click does nothing');
    b.send('/as alice');
    b.send(click);
    await b.waitFor(/提示（给 alice）: 已切换/);
    await b.waitFor(answered('看一下翻页'));
    await b.waitFor(answered('另一件事'));
    // An answer in the main chat contains everything it received, printed line by line.
    await b.waitFor(/^第二句闲聊$/);
    assert.ok(
      b.output.indexOf('\n在吗\n') < b.output.indexOf('\n第二句闲聊\n'),
      'the main chat answers one by one in order',
    );
    const { token, raw } = askedWith('看一下翻页');
    assert.equal(token, TOKEN[SPARE]);
    assert.match(raw, /青苹果/, 'on another account, everything said before is still there');
    assert.match(b.output, /已切换到备用账号/);
    assert.match(dmOf(b).join('\n'), /已切换到账号「乙」/);
    assert.equal(lab.mock.refused.length, refused, 'nothing more was requested from the used-up account');
    b.send(click);
    await b.waitFor(/提示（给 alice）: 未切换：该卡片已处理/);
    assert.deepEqual(
      elsewhere.filter((h) => /claude|anthropic|model\.test/.test(h)),
      [],
      'the other account still uses the same line',
    );
  });

  it('INV-05: automatic switching; when all are used up it waits without buttons; back on the original account it uses the latest conversation', async () => {
    const dataDir = dataDirFor({ spares: [SPARE], autoSwitch: true });
    const web = await webFor(dataDir);
    try {
      const b = start(dataDir);
      await turn(b, '先记住暗号青苹果');
      runOut(FIRST);
      const out = await turn(b, '再记住暗号红石榴');
      assert.match(out, /已切换到备用账号/);
      assert.equal(askedWith('红石榴').token, TOKEN[SPARE]);
      assert.match(askedWith('红石榴').raw, /青苹果/);

      runOut(SPARE, 3 * HOUR);
      b.send('暗号都有哪些');
      await b.waitFor(/全部账号的额度都已用完，(\d\d-\d\d )?\S+ 恢复后自动继续/);
      assert.deepEqual(dmOf(b), [], 'nothing to switch to, so no admin is asked');

      // The original account reset early: a manual refresh notices, and it carries on at once.
      refresh(FIRST);
      assert.match(text((await web.press('plan-refresh', { plan: FIRST })).body), /套餐用量已更新/);
      await b.waitFor(answered('暗号都有哪些'));
      const { token, raw } = askedWith('暗号都有哪些');
      assert.equal(token, TOKEN[FIRST]);
      assert.match(raw, /青苹果[\s\S]*红石榴/, 'what was said on the backup account is there too');

      // A conversation record that was changed is not moved: a new session starts, with only what was said in the
      // thread given again.
      const root = join(accountHome(dataDir, FIRST), 'projects');
      const file = readdirSync(root, { recursive: true }).find((f) => String(f).endsWith('.jsonl'));
      const path = join(root, String(file));
      writeFileSync(path, readFileSync(path, 'utf8').replaceAll('青苹果', '毒苹果'));
      runOut(FIRST);
      refresh(SPARE);
      await web.press('plan-refresh', { plan: SPARE });
      await turn(b, '最后一个问题');
      assert.equal(askedWith('最后一个问题').token, TOKEN[SPARE]);
      assert.doesNotMatch(askedWith('最后一个问题').raw, /毒苹果/);
    } finally {
      await web.stop();
    }
  });

  it('INV-19: adding a backup account in the admin console really asks once, and only accepts the same provider; switching works at once; old threads carry on after changing the preferred account', async () => {
    const dataDir = dataDirFor({});
    const web = await webFor(dataDir);
    const saved = () => JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')).direct;
    try {
      assert.match(text((await web.press('direct-save', { agent: 'claude-code', account: FIRST })).body), /验证通过/);
      await web.press('terminal');
      await web.press('skip', { step: 'harness' });
      await web.press('finish');
      const add = async (account: string) => text((await web.press('spare-add', { bot: '', account })).body);
      assert.match(await add(GOOGLE), /请选择其他 Claude 账号/);
      runOut(SPARE);
      assert.match(await add(SPARE), /备用账号未添加。.*额度已用完/);
      assert.equal(saved().spares, undefined);
      refresh(SPARE);
      assert.match(await add(SPARE), /备用账号「乙」验证通过，已添加。服务启动后生效/);
      assert.deepEqual(saved().spares, [SPARE]);
      assert.match(text((await web.open('accounts')).body), /乙 .*（备用）/);
      assert.match(text((await web.press('account-drop', { account: SPARE })).body), /正在使用该账号，请先更换/);

      let b = start(dataDir);
      await turn(b, '先记住暗号青苹果');
      const used = await web.press('spare-use', { bot: '', account: SPARE });
      assert.match(text(used.body), /已切换到账号「乙」，立即生效/);
      await turn(b, '再记住暗号红石榴');
      assert.equal(askedWith('红石榴').token, TOKEN[SPARE]);
      assert.match(askedWith('红石榴').raw, /青苹果/);

      // With B as the preferred account, B is removed from the backups; back on A, the conversations are all there.
      await web.press('direct-save', { agent: 'claude-code', account: SPARE });
      assert.equal(saved().spares, undefined);
      await web.press('direct-save', { agent: 'claude-code', account: FIRST });
      b.kill('SIGTERM');
      await b.exited;
      b = start(dataDir);
      await turn(b, '暗号都有哪些');
      assert.equal(askedWith('暗号都有哪些').token, TOKEN[FIRST]);
      assert.match(askedWith('暗号都有哪些').raw, /青苹果[\s\S]*红石榴/);
    } finally {
      await web.stop();
    }
  });
});
