// Website sign-in (D-93) with a real service, admin console, sandbox, Chrome and Claude Code; the website, model and
// OpenCLI are fake.
// From not installed, to an admin signing in, to the agent getting results; writes still need approval (INV-08).
//
// Needs Linux, Chrome, bubblewrap, socat, ripgrep and openssl, and cannot run as root. Skipped without Chrome, which
// browser.test.ts guarantees on CI.
import assert from 'node:assert/strict';
import type { Server } from 'node:https';
import { after, before, describe, it } from 'node:test';
import { createBrowser } from '../../src/executor/index.ts';
import { type BrainProcess, CLI, NODE_ARGS } from '../support/brain.ts';
import { anyChrome, fakeSites, placeChrome } from '../support/chrome.ts';
import { bash, Lab, setupAccess, turn } from '../support/lab.ts';
import { placeOpencli } from '../support/opencli.ts';
import { text, WebClient } from '../support/web-client.ts';

const chrome = anyChrome();
const lab = new Lab();
let sites: Server;
let dataDir = '';
let b: BrainProcess;
let web: WebClient;

/**
 * Without a cookie it says a sign-in is needed with exit code 77, like the real one; hot returns nothing yet reports
 * success when not signed in.
 */
const MAIN = `import dep from 'ws';
const [site, name] = process.argv.slice(2);
const ws = new WebSocket(process.env.OPENCLI_CDP_ENDPOINT);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let n = 0; const wait = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); m.id ? wait.get(m.id)(m) : wait.get(m.method)?.(m); };
const cmd = (method, params = {}) => new Promise((ok) => { wait.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
const loaded = new Promise((ok) => wait.set('Page.loadEventFired', ok));
await cmd('Page.navigate', { url: 'https://www.' + site + '.com/' }); await loaded;
if (name === 'question') { console.log(JSON.stringify({ ok: false, error: { code: 'SECURITY_BLOCK' } })); process.exit(1); }
if (name === 'pins') { console.error(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } })); process.exit(77); }
if (name === 'user' || name === 'like') {
  const seen = (await cmd('Runtime.evaluate', { expression: 'const s = localStorage.' + name + '; localStorage.' + name + ' = (s ?? "") + "x"; s', returnByValue: true })).result.result.value;
  if (!seen) { console.log(JSON.stringify({ ok: false, error: { message: 'Inspected target navigated or closed' } })); process.exit(1); }
}
const cookie = (await cmd('Runtime.evaluate', { expression: 'document.cookie', returnByValue: true })).result.result.value;
if (!cookie && name !== 'hot') { console.error(JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED' } })); process.exit(77); }
console.log(JSON.stringify({ ok: true, data: cookie ? [{ name, cookie }] : [] })); process.exit();
`;

const SCREEN = 'site-screen?key=site:zhihu:0';

const run = async (command: string) => {
  lab.scripts.cmd = bash(command, '做完了 {{result}}');
  await turn(b, 'SCRIPT:cmd');
  return lab.mock.requests.findLast((r) => r.script === 'cmd' && r.lastToolResult !== undefined)?.lastToolResult ?? '';
};

before(async () => {
  if (!chrome) return;
  await lab.start('openssl');
  dataDir = lab.dir('d-');
  sites = await fakeSites(lab.dir('w-'), (_, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(
      `<body style="margin:0"><button style="width:100vw;height:100vh" onclick="document.cookie='who=team;max-age=9999;path=/;domain=zhihu.com';location.reload()">login`,
    );
  });
  placeOpencli(dataDir, MAIN);
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
  b = lab.brain({ dataDir, user: 'dev-alice' });
  // With one finished task, the admin console no longer stops at the wizard.
  await run('true');
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
});
after(async () => {
  await web?.stop();
  if (chrome) await createBrowser(dataDir).remove();
  sites?.close();
  await lab.close();
});

const LOGIN_CARD = /<h2>网站登录</;

describe('website sign-in (D-93)', { timeout: 300_000, skip: chrome ? false : 'this machine has no Chrome' }, () => {
  const place = { tool: 'opencli', site: 'zhihu', n: '0' };

  it('after adding a site, offers to install the browser component; without it the agent is told where to install it', async () => {
    const form = { use: 'opencli', name: 'opencli', description: '公开信息', level: 'all' };
    const add = await web.open('tools/add/opencli');
    assert.match(add.body, /type="checkbox" name="resources" value="twitter"/);
    assert.match(add.body, /type="checkbox" name="resources" value="reddit"/);
    assert.match(add.body, /type="checkbox" name="resources" value="youtube"/);
    assert.match(text(add.body), /免登录站点[\s\S]*需登录站点（浏览器）/);
    const made = await web.press('tool-add', { ...form, resources: '36kr' });
    assert.equal(made.at, 'tools/opencli');
    // Only checks that this part is there: a sentence where sites are chosen mentions it too.
    assert.doesNotMatch(made.body, LOGIN_CARD);
    const none = await web.press('tool-sites', { name: 'opencli' });
    assert.match(text(none.body), /请至少选择一个站点/);
    const typo = await web.press('tool-sites', { name: 'opencli', resources: '36kr zhihuu' });
    assert.match(text(typo.body), /没有站点 zhihuu/);
    const more = await web.press('tool-sites', { name: 'opencli', resources: '36kr zhihu' });
    assert.match(more.body, LOGIN_CARD);
    assert.match(text(more.body), /已更新.*网站登录 尚未安装浏览器组件 知乎需要在浏览器中打开.*zhihu\.com/);
    assert.match(await run('opencli zhihu search x'), /浏览器组件尚未安装，请管理员/);
    placeChrome(dataDir, chrome as string, sites);
    const ready = await web.press('browser-install');
    assert.match(text(ready.body), /浏览器组件已安装。.*知乎 尚未检查/);
    assert.match(ready.body, /href="tools\/login\/opencli\/zhihu\/0">去登录</);
  });

  it('when not signed in, the agent sees the reason and admins are notified once', async () => {
    const from = b.output.length;
    const out = await run('opencli zhihu search x; echo "码 $?"; opencli zhihu search y; opencli zhihu hot');
    assert.equal(out.match(/zhihu 需要登录或通过验证，请管理员在管理后台/g)?.length, 2, out);
    assert.match(out, /zhihu 没有返回内容：可能确实没有，也可能是还没有登录/);
    await b.waitFor(/^\[私聊 ops-carol\].*知乎 需要登录或验证/, 30_000, from);
    assert.equal(b.output.slice(from).match(/知乎 需要登录或验证/g)?.length, 1);
  });

  it('an admin signs in through the view, and the agent can use it as soon as the check passes; the view closes after use', async () => {
    const page = await web.press('site-open', place);
    assert.equal(page.at, 'tools/login/opencli/zhihu/0');
    assert.match(page.body, /data-screen="part\/site-screen\?key=site:zhihu:0"/);
    assert.match(await web.part(SCREEN), /^<img alt="" src="data:image\/jpeg;base64,\/9j\//);
    // Another admin signs in to a different website at the same time, then opens the same one: each has their own view,
    // and one already open is not replaced.
    const weibo = { tool: 'opencli', site: 'weibo', n: '0' };
    await web.press('tool-sites', { name: 'opencli', resources: '36kr zhihu weibo' });
    await web.press('site-open', weibo);
    assert.match(await web.part('site-screen?key=site:weibo:0'), /^<img/);
    assert.match(await web.part(SCREEN), /^<img/);
    const early = await web.press('site-check', place);
    assert.match(text(early.body), /知乎：尚未登录，或需要完成验证/);
    const steps = ['down', 'up'].map((k) => ({ k, x: 0.5, y: 0.5 }));
    await web.press('site-input', { key: 'site:zhihu:0', steps: JSON.stringify(steps) });
    await new Promise((r) => setTimeout(r, 500));
    assert.match(
      await web.part(SCREEN),
      / data-moved>$/,
      'a jump in the view after signing in triggers one automatic check',
    );
    assert.doesNotMatch(await web.part(SCREEN), /data-moved/, 'only once');
    await web.press('site-open', place);
    assert.match(await web.part(SCREEN), /^<img/);
    await new Promise((r) => setTimeout(r, 500));
    const done = await web.press('site-check', place);
    assert.equal(done.at, 'tools/opencli');
    assert.match(text(done.body), /知乎可以正常使用.*知乎 正常，检查于/);
    assert.match(await web.part(SCREEN), /画面已关闭/);
    assert.match(await web.part('site-screen?key=site:weibo:0'), /^<img/, 'closes only the one that passed the check');
    assert.match(await run('opencli zhihu search x'), /"cookie":"who=team"/);
    assert.match(
      await run('opencli zhihu user x'),
      /"cookie":"who=team"/,
      'a read interrupted by a page jump runs once more automatically',
    );
    const rejected = await run('opencli zhihu pins x');
    assert.match(rejected, /登录状态正常/, 'still signed in; the website only refused this request');
    assert.doesNotMatch(rejected, /需要登录或通过验证/);
    assert.match(text((await web.open('tools/opencli')).body), /知乎 正常/, 'nothing that needs attention');
  });

  it('INV-08: posting and liking need approval each time; signing in and private content are not open', async () => {
    assert.match(await run('opencli zhihu like x'), /没有 tools\/opencli\/zhihu 的写入权限.*已提交申请/);
    assert.match(
      await run('opencli zhihu login; opencli zhihu collections'),
      /zhihu login 未开放[\s\S]*collections 未开放/,
    );
  });

  it('the website asks for verification: the platform pauses and does not touch it again, and admins are told every time; it resumes after the check passes', async () => {
    const from = b.output.length;
    const out = await run('opencli zhihu question 1; opencli zhihu search x');
    assert.equal(out.match(/已暂停对它的全部操作/g)?.length, 2, out);
    await b.waitFor(/^\[私聊 ops-carol\].*知乎 需要登录或验证/, 30_000, from);
    assert.match(text((await web.open('tools/opencli')).body), /知乎 网站要求验证，已暂停使用/);
    const done = await web.press('site-check', place);
    assert.match(text(done.body), /知乎可以正常使用/);
    assert.match(await run('opencli zhihu search x'), /"cookie":"who=team"/);
  });

  it('needs a sign-in again after signing out; back to not installed after removal', async () => {
    const out = await web.press('site-forget', place);
    assert.match(text(out.body), /已退出知乎。.*知乎 尚未检查/);
    assert.match(await run('opencli zhihu search x'), /需要登录或通过验证/);
    const gone = await web.press('browser-remove');
    assert.match(text(gone.body), /已删除.*尚未安装浏览器组件/);
  });
});
