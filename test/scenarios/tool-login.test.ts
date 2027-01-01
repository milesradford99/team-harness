// Sign-in authorization (D-97) with a real service, admin console, tool sandbox and Claude Code, facing a mock MCP
// service and authorization server (mock-notion.ts):
// - an admin signs in through the admin console, sees which account it is, and it is enabled only after confirming; the
//   agent can use it right away.
// - the refresh token is used only by the service, and is not in the agent, tool processes, pages or records (INV-22,
//   INV-01).
// - redirects that do not match this sign-in are never accepted; a wrong sign-in can be cancelled and is revoked on the
//   other side too.
// - several processes needing a token at once renew it only once; when it stops working the message says so, and admins
//   are notified once.
//
// Needs Linux, bubblewrap, socat, ripgrep and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { type LoginFiles, Secrets } from '../../src/config/index.ts';
import type { ToolLogin } from '../../src/contracts/index.ts';
import { type BrainProcess, CLI, NODE_ARGS, until } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, th, turn } from '../support/lab.ts';
import { MockNotion } from '../support/mock-notion.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
let notion: MockNotion;
let dataDir = '';
let b: BrainProcess;
let web: WebClient;
let files: LoginFiles;
const trust = () => ({ NODE_EXTRA_CA_CERTS: notion.caFile });

/** The command line must reach the mock service, which lives in this process, so the synchronous th cannot be used. */
const cli = async (...words: string[]) => {
  const args = [...NODE_ARGS, CLI, ...words, '--data-dir', dataDir];
  const { stdout } = await promisify(execFile)(process.execPath, args, { env: { ...process.env, ...trust() } });
  return stdout;
};

function enable(more: object = {}, name = 'wiki') {
  const dir = join(lab.dir('tool-'), name);
  mkdirSync(dir);
  const manifest = {
    ...{ description: '团队文档', mcp: { url: `${notion.base}/mcp` }, login: {} },
    ...{ connect: { MCP: notion.address }, env: { NODE_EXTRA_CA_CERTS: 'ca.crt' } },
    actions: { 'notion-search': { access: 'read' }, 'notion-create-pages': { access: 'write' } },
    ...more,
  };
  writeFileSync(join(dir, 'tool.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'ca.crt'), readFileSync(notion.caFile));
  return th(dataDir, ['tool', 'enable', dir, '--for', 'all', '--yes']);
}

async function run(command: string) {
  lab.scripts.cmd = bash(command, '做完了 {{result}}');
  await turn(b, 'SCRIPT:cmd');
  return lab.mock.requests.findLast((r) => r.script === 'cmd' && r.lastToolResult !== undefined)?.lastToolResult ?? '';
}
const search = () => run('th wiki notion-search --query 发布流程');

/** Clicks "Sign in" in the admin console and returns the address to go to. */
async function begin(name = 'wiki') {
  await web.open(`tools/${name}`);
  const page = await web.press('tool-login', { name });
  assert.equal(page.at, 'connections/login', text(page.body));
  const url = /href="(https:[^"]*\/authorize[^"]*)"/.exec(page.body)?.[1]?.replaceAll('&amp;', '&') ?? '';
  return { url, page: text(page.body) };
}
/** The browser comes back with the result, without the admin console's token. */
const back = async (to: URL) => web.open(`${to.pathname}${to.search}`);
async function login() {
  await back(notion.approve((await begin()).url));
  return web.press('tool-login-save');
}
/** Makes the saved one about to expire, so the next use renews it. */
const age = (patch: Partial<ToolLogin> = { until: Date.now() + 1000, renewed: Date.now() - 3600_000 }) =>
  files.save('wiki', { ...(files.get('wiki') as ToolLogin), ...patch });

before(async () => {
  await lab.start('openssl');
  notion = new MockNotion(lab.dir('ca-'));
  await notion.start();
  dataDir = lab.dir('d-');
  files = new Secrets(dataDir).logins;
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
  assert.match(enable(), /登录授权得到的令牌[\s\S]*尚未登录授权/);
  b = lab.brain({ dataDir, user: 'dev-alice', env: { ...trust(), TH_LOOK_MS: '200' } });
  // The admin console stops showing the setup wizard only after a successful turn.
  await run('echo 好');
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], trust());
});
after(async () => {
  await web?.stop();
  notion?.stop();
  await lab.close();
});

describe('sign-in authorization', { timeout: 300_000 }, () => {
  it('when not signed in, says whom to ask; works after signing in and confirming the account', async () => {
    assert.match(await search(), /尚未登录授权，请管理员在管理后台的“外部工具”中登录/);
    assert.match(text((await web.open('connections')).body), /wiki 团队文档 需要登录/);
    const { url, page } = await begin();
    assert.match(page, /不要使用个人账号.*无痕窗口/);
    const seen = await back(notion.approve(url));
    assert.equal(seen.at, 'connections/login');
    assert.match(text(seen.body), /确认登录账号.*127\.0\.0\.1 未提供账号信息/);
    assert.deepEqual(files.names(), [], 'not saved before the confirmation');
    assert.match(await search(), /尚未登录授权/);
    const done = await web.press('tool-login-save');
    assert.equal(done.at, 'tools/wiki');
    assert.match(text(done.body), /登录授权已更新.*登录时间/);
    assert.match(await search(), /"by":"团队机器人","name":"notion-search","got":\{"query":"发布流程"\}/);
    assert.match(text((await web.press('tool-check', { name: 'wiki' })).body), /连接正常/);
    await b.waitFor(/^\[私聊 ops-carol\] .*完成了登录授权：工具 wiki/, 10_000);
  });

  it("INV-22: refresh and access tokens are not given to the agent, nor in pages, records or the database; only the service's account can read the file", async () => {
    const out = await run('env; th wiki notion-search --query x; cat ~/.team-harness/logins/* 2>&1');
    assert.match(out, /"token":"\*\*\*"/, 'hidden even when the service returns the token itself');
    const pages = await Promise.all(['tools/wiki', 'connections', 'keys', 'changes'].map((p) => web.open(p)));
    const everything = [
      ...lab.mock.requests.map((r) => r.raw),
      ...pages.map((p) => p.body),
      ...[b.output, readFileSync(join(dataDir, 'brain.db'), 'latin1')],
    ].join('');
    for (const t of [...notion.refreshTokens, ...notion.accessTokens]) assert.ok(!everything.includes(t));
    assert.equal(statSync(join(dataDir, 'logins', 'wiki.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(dataDir, 'logins')).mode & 0o777, 0o700);
  });

  it('INV-22: a redirect that does not match this sign-in is refused without affecting the one in progress, and is void after one use', async () => {
    const { url } = await begin();
    const to = notion.approve(url, '另一个账号');
    const bad = (k: string, v: string | undefined) => {
      const next = new URL(to);
      if (v === undefined) next.searchParams.delete(k);
      else next.searchParams.set(k, v);
      return next;
    };
    const saved = notion.grants.length;
    for (const state of ['', 'x'.repeat(43), undefined]) {
      const to = bad('state', state);
      const { status, headers } = await web.raw(`${to.pathname}${to.search}`);
      assert.deepEqual(
        [status, headers.location],
        [403, undefined],
        'the address of the admin console contains a token, which must not be passed on',
      );
    }
    assert.equal(notion.grants.length, saved);
    assert.match(text((await back(to)).body), /确认登录账号/);
    assert.equal((await back(to)).status, 403, 'the same address is accepted only once');
    await web.open('connections/login');
    const cancelled = await web.press('tool-login-cancel');
    assert.match(text(cancelled.body), /已取消登录/);
    assert.equal(notion.grants.at(-1)?.dead, 'ended', 'the cancelled one is revoked on the other side too');
    assert.match(await search(), /"by":"团队机器人"/, 'the original is not affected');
    assert.match(text((await web.press('tool-login-save')).body), /本次登录已失效/);
  });

  it('cancelled while exchanging the token: the one received is revoked too, and does not stay on the other side', async () => {
    const to = notion.approve((await begin()).url);
    const { promise, resolve } = Promise.withResolvers<void>();
    notion.hold = promise;
    notion.asked.length = 0;
    const coming = web.raw(`${to.pathname}${to.search}`);
    await until(() => notion.asked.includes('POST /token'), 10_000, 'went to exchange the token');
    await web.press('tool-login-cancel');
    notion.hold = undefined;
    resolve();
    await coming;
    assert.equal(notion.grants.at(-1)?.dead, 'ended');
    assert.match(await search(), /"by":"团队机器人"/, 'the original is not affected');
  });

  it('INV-22: no token exchange when the redirect comes from someone else or does not say from whom', async () => {
    for (const iss of ['https://evil.example', undefined]) {
      const to = notion.approve((await begin()).url);
      if (iss) to.searchParams.set('iss', iss);
      else to.searchParams.delete('iss');
      const before = notion.grants.length;
      assert.match(text((await back(to)).body), /登录未完成：返回的授权服务与发起登录时的不一致/);
      assert.equal(notion.grants.length, before);
      await web.press('tool-login-cancel');
    }
  });

  it("INV-22: does not start when the other side's public information is wrong: pretending to be another service, sending tokens to an undeclared address, or no PKCE", async () => {
    await web.open('tools/wiki');
    const cases: [object, RegExp][] = [
      [{ issuer: 'https://evil.example' }, /信息与地址不一致/],
      [{ registration_endpoint: 'https://127.0.0.1:1/register' }, /不在声明的 connect 中/],
      [{ code_challenge_methods_supported: ['plain'] }, /不支持 PKCE/],
      [{ registration_endpoint: undefined }, /不支持自动登记，请改用粘贴令牌/],
    ];
    for (const [meta, why] of cases) {
      notion.meta = { ...meta };
      assert.match(text((await web.press('tool-login', { name: 'wiki' })).body), why);
    }
    notion.meta = { token_endpoint: 'https://127.0.0.1:1/token' };
    const { url } = await begin();
    assert.match(text((await back(notion.approve(url))).body), /登录未完成：.*不在声明的 connect 中/);
    await web.press('tool-login-cancel');
    notion.meta = {};
  });

  it('renewed automatically when about to expire; several processes at once renew only once, which the other side does not take for reuse', async () => {
    const src = (path: string) => JSON.stringify(new URL(`../../src/${path}`, import.meta.url).href);
    const script = `
      const { openState } = await import(${src('brain/state.ts')});
      const { ToolLogins } = await import(${src('brain/tool-logins.ts')});
      const { ToolStore } = await import(${src('tools/index.ts')});
      const { db, secrets } = openState(${JSON.stringify(dataDir)});
      const logins = new ToolLogins(db, secrets.logins);
      const { tool } = new ToolStore(db).get('wiki');
      console.log(JSON.stringify(await Promise.all([1, 2, 3].map(() => logins.token(tool)))));`;
    const ask = async () => {
      const args = [...NODE_ARGS, '--input-type=module', '-e', script];
      const { stdout } = await promisify(execFile)(process.execPath, args, { env: { ...process.env, ...trust() } });
      return JSON.parse(stdout) as string[];
    };
    for (let i = 0; i < 4; i++) {
      age();
      const tokens = new Set((await Promise.all([...Array(5)].map(ask))).flat());
      assert.deepEqual([...tokens], [files.get('wiki')?.access], 'all got the same one, the one that is saved');
    }
    assert.match(await cli('tool', 'show', 'wiki'), /notion-search（已开放）/);
    const { renewed, access } = files.get('wiki') as ToolLogin;
    age({ renewed: renewed - 25 * 3600_000 });
    await until(
      () => files.get('wiki')?.access !== access,
      10_000,
      'unused for a day, so the service renews it by itself',
    );
    const g = notion.grants.find((x) => !x.dead);
    assert.equal(g?.access.length, 6, 'one sign-in, five renewals');
  });

  it('the access token expires early: gets another and tries again; while the authorization server is down, a valid one keeps working', async () => {
    notion.refuse();
    assert.match(await search(), /"by":"团队机器人"/);
    notion.down = true;
    age({ until: Date.now() + 60_000, renewed: Date.now() - 3600_000 });
    assert.match(await search(), /"by":"团队机器人"/);
    age({ until: Date.now() - 1000 });
    assert.match(await search(), /暂时无法续期登录授权，请稍后重试/);
    notion.down = false;
    assert.match(await search(), /"by":"团队机器人"/, 'works again after recovery, without signing in again');
  });

  it('INV-22: when the declaration changes its address, the earlier sign-in no longer works: tokens go only to the service that was signed in to', async () => {
    enable({ mcp: { url: `${notion.base}/other` } });
    notion.asked.length = 0;
    assert.match(await search(), /登录授权不再适用，服务地址已更改/);
    assert.deepEqual(notion.asked, []);
    enable();
    assert.match(await search(), /"by":"团队机器人"/);
  });

  it('revoked by the other side: says so, shows in the admin console and self-check, and admins are told only once; signing in again fixes it', async () => {
    notion.revoke();
    age();
    assert.match(await search(), /登录授权已失效（对方返回 invalid_grant）/);
    const tokens = notion.asked.length;
    assert.match(await search(), /登录授权已失效/);
    assert.equal(notion.asked.length, tokens, 'does not ask again once it is known to be invalid');
    assert.match(text((await web.open('')).body), /工具 wiki 的登录授权已失效.*重新登录/);
    await b.waitFor(/^\[私聊 ops-carol\] .*工具 wiki 的登录授权已失效/, 10_000);
    assert.match(text((await login()).body), /登录授权已更新/);
    assert.match(await search(), /"by":"团队机器人"/);
  });

  it('reminds people shortly before the latest sign-in deadline; removing the tool revokes it on the other side too and keeps no token', async () => {
    age({ expires: new Date(Date.now() + 2 * 24 * 3600_000).toLocaleDateString('sv-SE') });
    assert.match(text((await web.open('')).body), /工具 wiki 的登录授权将于 .* 到期，剩余 2 天/);
    await b.waitFor(/^\[私聊 ops-carol\] .*登录授权将于 .* 到期，剩余 2 天/, 10_000);
    assert.equal(b.output.match(/私聊 ops-carol\] .*登录授权已失效/g)?.length, 1);
    assert.match(await cli('tool', 'remove', 'wiki'), /已移除工具 wiki。\n/);
    assert.deepEqual(files.names(), []);
    assert.equal(notion.grants.at(-1)?.dead, 'ended');
    assert.equal(rows(dataDir, "SELECT * FROM tool_changes WHERE what = 'login'").length, 2);
  });
});
