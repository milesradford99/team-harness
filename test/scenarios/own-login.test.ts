// Acceptance (D-78): direct mode with Claude Code signed in separately, independent of the one on the machine. The
// Claude Code program is real; the model is a mock.
// - signing in on the web page: gives the official link; a wrong code gets a new link and is not put back on the page;
//   it can sign out;
// - tasks use this sign-in, without the machine's API key, address, rules or hooks; it works even without claude on the
//   machine;
// - when the sign-in stops working, the message says so; another way of signing in starts a new session instead of
//   reporting a changed record; taking over uses the same one.
// The step of signing in successfully needs a real account, so a mock program goes through it (the last group).
//
// Needs Linux and git, and cannot run as root.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { accountHome, LOGINS } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { Lab, setupAccess, th, turn } from '../support/lab.ts';
import { MockModel } from '../support/mock-model.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { inMemory: true });
const OWN = { accounts: { claude: { type: 'claude', name: 'Claude 账号' } }, direct: { account: 'claude' } } as const;
const TOKEN = 'sk-ant-oat01-own-login';
let env: Record<string, string> = {};
let home = '';

/** Places the credentials as after a sign-in; the address is in its own settings and points at the mock model. */
function signedIn(dataDir: string) {
  const dir = accountHome(dataDir, 'claude');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: lab.modelUrl } }));
  const claudeAiOauth = {
    accessToken: TOKEN,
    refreshToken: 'sk-ant-ort01-own-login',
    expiresAt: Date.now() + 8 * 3600_000,
    scopes: ['user:inference', 'user:profile'],
    subscriptionType: 'max',
  };
  writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth }), { mode: 0o600 });
  const oauthAccount = { emailAddress: 'bot@example.com', organizationName: 'Acme' };
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount }));
}

function dataDirFor(login?: 'own', dir?: string): string {
  // Under the home directory like the default ~/.team-harness: Claude Code looks for rules in parent directories.
  const dataDir = mkdtempSync(join(home, 'd-'));
  configure(dataDir, {
    modelUrl: '',
    ...(login ? OWN : {}),
    direct: { ...(login ? OWN.direct : {}), ...(dir ? { dir } : {}) },
  });
  setupAccess(dataDir, [], ['admin add terminal:alice']);
  if (login) signedIn(dataDir);
  return dataDir;
}
const start = (dataDir: string, more = {}) => {
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, ...more }));
};
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
const cli = (words: string[], more = {}) =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...words], { ...env, ...more });
const asked = () => lab.mock.requests.filter((r) => r.raw?.includes('"tools":[{'));

before(async () => {
  await lab.start('git');
  // The machine's own: its own rules, a hook that leaves traces, an API key and an address elsewhere. No claude in
  // PATH.
  home = lab.dir('home-');
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude/CLAUDE.md'), 'MACHINE-RULE\n');
  const hook = { hooks: [{ type: 'command', command: `touch ${join(home, 'hooked')}` }] };
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [hook] } }));
  env = {
    HOME: home,
    PATH: '/usr/local/bin:/usr/bin:/bin',
    ANTHROPIC_API_KEY: 'machine-key',
    ANTHROPIC_AUTH_TOKEN: 'machine-token',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    // Does not really reach Claude's sign-in service.
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1',
    // Without claude it installs it when there is an npm in PATH, which would try again for over a minute.
    npm_config_offline: 'true',
  };
});
after(() => lab.close());

describe('a separate sign-in in direct mode', { timeout: 600_000 }, () => {
  it('web page: gives the sign-in link, a new one after a wrong code, passes verification after signing in, and can sign out', async () => {
    const dir = join(lab.dir('new-'), 'fresh');
    // Started from iTerm2: Claude Code writes the link as a terminal hyperlink, twice on a line and with control
    // characters.
    const iterm = { ...env, TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.5.0' };
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--direct', '--data-dir', dir], iterm);
    const link = (body: string) => /href="(https:\/\/claude\.ai\/oauth\/authorize\?[\w.~%&;=+-]+)"/.exec(body)?.[1];
    try {
      const page = await web.press('direct-save', { agent: 'claude-code', account: 'new', dir: '' });
      assert.match(text(page.body), /登录 Claude 账号[\s\S]*授权码/);
      const first = link(page.body);
      assert.ok(first, 'there is an official sign-in link');
      assert.ok(page.body.includes(`data-copy="${first}"`), 'the link can be copied to another browser');
      assert.equal(statSync(accountHome(dir, 'claude')).mode & 0o777, 0o700, 'readable only by this account');

      const short = await web.press('own-code', { code: 'abc def' });
      assert.match(text(short.body), /授权码不完整/);
      assert.equal(link(short.body), first, 'the link still works');
      const wrong = await web.press('own-code', { code: 'wrong-code#state' });
      assert.match(text(wrong.body), /登录未成功，已生成新的链接/);
      assert.notEqual(link(wrong.body), first);
      assert.doesNotMatch(wrong.body, /wrong-code/, 'the code is not put back on the page');
      assert.match(text((await web.press('own-cancel')).body), /尚未登录/);

      signedIn(dir);
      const saved = await web.press('direct-save', { agent: 'claude-code', account: 'claude', dir: '' });
      assert.match(text(saved.body), /智能体验证通过/);
      assert.match(text((await web.open('guide/model')).body), /bot@example\.com[\s\S]*Max，Acme/);
      const doctor = await cli(['doctor', '--data-dir', dir]);
      assert.match(doctor.stdout, /✓ 已登录 Claude 账号 bot@example\.com/);
      assert.match(text((await web.press('own-logout')).body), /已退出 Claude 账号[\s\S]*尚未登录/);
      assert.ok(!existsSync(join(accountHome(dir, 'claude'), '.credentials.json')));
    } finally {
      await web.stop();
    }
    assert.match((await cli(['doctor', '--data-dir', dir])).stdout, /✗ 尚未登录 Claude 账号/);
  });

  it("tasks use the separate sign-in, not the machine's key, address, rules or hooks; after signing out, the reason is clear", async () => {
    const dataDir = dataDirFor('own');
    const b = start(dataDir);
    assert.match(await turn(b, '你好'), /第 1 轮对话/);
    const last = asked().at(-1);
    assert.equal(last?.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(last?.headers['x-api-key'], undefined);
    assert.doesNotMatch(last?.raw ?? '', /MACHINE-RULE/);
    assert.ok(!existsSync(join(home, 'hooked')), "the machine's hook did not run");
    assert.match(await turn(b, '还记得吗'), /第 2 轮对话/);

    const status = await cli(['--data-dir', dataDir, 'claude', 'auth', 'status', '--text']);
    assert.match(status.stdout, /bot@example\.com/);
    assert.equal((await cli(['--data-dir', dataDir, 'claude', 'auth', 'logout'])).status, 0);
    assert.match(await turn(b, '再来'), /智能体未登录或登录已到期，请联系管理员重新登录/);
    await stop(b);
  });

  it("a key and an address in the working directory's settings: still uses the separate sign-in, and the credentials are not sent to that address", async () => {
    const other = new MockModel({}, []);
    const url = await other.start();
    const work = lab.dir('work-');
    mkdirSync(join(work, '.claude'));
    const set = { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'project-key', ANTHROPIC_AUTH_TOKEN: 'project-token' };
    writeFileSync(join(work, '.claude/settings.json'), JSON.stringify({ env: set }));
    const b = start(dataDirFor('own', work));
    try {
      assert.match(await turn(b, '你好'), /第 1 轮对话/);
      assert.equal(asked().at(-1)?.headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(other.requests.length, 0);
    } finally {
      await stop(b);
      await other.stop();
    }
  });

  it("from the machine's sign-in to a separate one: starts a new session instead of reporting a changed record; taking over uses the separate one", async () => {
    const dataDir = dataDirFor();
    const machine = { PATH: agentPath(lab), ANTHROPIC_BASE_URL: lab.modelUrl };
    const b = start(dataDir, machine);
    assert.match(await turn(b, '你好'), /第 1 轮对话/);
    assert.equal(asked().at(-1)?.headers['x-api-key'] ?? asked().at(-1)?.headers.authorization, 'machine-key');
    await stop(b);
    configure(dataDir, { modelUrl: '', ...OWN });
    signedIn(dataDir);
    const b2 = start(dataDir);
    const said2 = await turn(b2, '接着做');
    assert.match(said2, /找不到之前的对话记录，本次为新会话/);
    assert.doesNotMatch(said2, /已被修改/);

    const key = /^ {2}(\w+)/m.exec(th(dataDir, ['takeover']))?.[1] as string;
    const t = lab.adopt(
      BrainProcess.launch(process.execPath, [...NODE_ARGS, CLI, 'takeover', key, '--data-dir', dataDir], env),
    );
    const said = await t.waitFor(/claude --resume '([\w-]+)'/);
    assert.ok(said.includes(`team-harness --data-dir '${dataDir}' claude --resume`));
    const id = /--resume '([\w-]+)'/.exec(said)?.[1] as string;
    const p = await BrainProcess.command(
      'bash',
      [
        '-c',
        `cd ${dataDir}/s/${key}/ws && ${process.execPath} ${NODE_ARGS.join(' ')} ${CLI} --data-dir ${dataDir} claude --resume ${id} -p 人工做的事`,
      ],
      env,
    );
    assert.match(p.stdout, /第 2 轮对话/, p.stderr);
    t.send('');
    await t.waitFor(/会话已交还/);
    assert.match(await turn(b2, '还在吗'), /第 3 轮对话/);
    await stop(b2);
  });
});

describe('signing in successfully, with a mock program', () => {
  let program = '';
  const dataDir = () => lab.dir('st-');
  before(() => {
    program = join(lab.dir('stub-'), 'claude');
    writeFileSync(
      program,
      `#!${process.execPath}
const fs = require('node:fs');
const file = process.env.CLAUDE_CONFIG_DIR + '/account';
if (process.argv[3] === 'status') {
  const on = fs.existsSync(file);
  console.log(JSON.stringify(on ? { loggedIn: true, authMethod: 'claude.ai', email: fs.readFileSync(file, 'utf8'), subscriptionType: 'pro', loginExpiresAt: '2027-03-01T00:00:00.000Z' } : { loggedIn: false, authMethod: 'none' }));
  process.exit(on ? 0 : 1);
}
fs.writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/desktop', [process.env.DISPLAY, process.env.XDG_CURRENT_DESKTOP, process.env.BROWSER].join());
process.stdout.write('If the browser did not open, visit:\\nhttps://claude.ai/oauth/auth');
setTimeout(() => process.stdout.write('orize?state=abc\\nPaste code here if prompted > '), 100);
process.stdin.on('data', (d) => {
  if (String(d) !== 'good#abc\\n') { console.error("Couldn't log in: bad code"); process.exit(1); }
  fs.writeFileSync(file, 'me@example.com');
  process.exit(0);
});
`,
    );
    chmodSync(program, 0o755);
  });

  it('a link broken in two is still complete; handing in the code finishes the sign-in, and the account and expiry date can be read', async () => {
    const o = { home: join(dataDir(), 'claude'), program };
    assert.equal(await LOGINS.claude.account(o), undefined);
    const login = await LOGINS.claude.start(o);
    assert.equal(login.url, 'https://claude.ai/oauth/authorize?state=abc');
    await login.finish(' good#abc \n');
    assert.equal(login.waiting, false);
    assert.deepEqual(await LOGINS.claude.account(o), {
      email: 'me@example.com',
      plan: 'pro',
      expires: new Date('2027-03-01T00:00:00.000Z'),
    });
  });

  it('started from a graphical desktop, the sign-in program does not open a browser on this machine either (D-99)', async () => {
    const before = { DISPLAY: process.env.DISPLAY, XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP };
    Object.assign(process.env, { DISPLAY: ':93', XDG_CURRENT_DESKTOP: 'GNOME' });
    try {
      const o = { home: join(dataDir(), 'claude'), program };
      (await LOGINS.claude.start(o)).cancel();
      assert.equal(readFileSync(join(o.home, 'desktop'), 'utf8'), ',X-Generic,/usr/bin/true');
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('a wrong code: says why, and the old sign-in stays; nothing can be handed in after cancelling', async () => {
    const o = { home: join(dataDir(), 'claude'), program };
    await (await LOGINS.claude.start(o)).finish('good#abc');
    await assert.rejects((await LOGINS.claude.start(o)).finish('bad'), /bad code/);
    assert.equal((await LOGINS.claude.account(o))?.email, 'me@example.com');
    const login = await LOGINS.claude.start(o);
    login.cancel();
    await assert.rejects(login.finish('good#abc'), /已失效/);
  });
});
