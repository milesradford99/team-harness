// INV-21: in a browser where an admin signed in, a tool call can use only its own tab and its own website. Real Chrome
// and a real tool sandbox, with fake websites on this machine.
//
// Needs Linux, Chrome, bubblewrap, socat and openssl, and cannot run as root. A missing Chrome fails on CI and skips
// elsewhere.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:https';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ToolRunner } from '../../src/contracts/index.ts';
import { type Browser, createBrowser, createToolRunner } from '../../src/executor/index.ts';
import { until } from '../support/brain.ts';
import { anyChrome, fakeSites, placeChrome } from '../support/chrome.ts';
import { Lab } from '../support/lab.ts';

const chrome = anyChrome();
const lab = new Lab();
let sites: Server;
let dataDir = '';
let browser: Browser;
let runner: ToolRunner;

/**
 * Fake websites: report the cookies received; the sign-in page sets one after a button is clicked and text entered;
 * /away goes to another site.
 */
const PAGE = `<title>站</title><style>body{margin:0}input,button,a{position:absolute;left:0;width:50vw;height:20vh}</style>
<input style="top:0" id=i><button style="top:20vh" onclick="document.cookie='who='+i.value+';max-age=9999;path=/'">登录</button>
<a style="top:40vh" target=_blank href="/new">新窗口</a>`;

before(async () => {
  if (!chrome) return;
  await lab.start('openssl');
  dataDir = lab.dir('d-');
  sites = await fakeSites(lab.dir('w-'), (req, res) => {
    const host = String(req.headers.host).split(':')[0];
    if (req.url === '/away') return res.writeHead(302, { location: 'https://b.test/' }).end();
    if (req.url === '/set') res.setHeader('set-cookie', 'who=b; Max-Age=9999; Path=/');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url === '/login' ? PAGE : `<title>${host}${req.url}</title>${req.headers.cookie ?? '没有'}`);
  });
  process.env.TH_BROWSER_IDLE_MS = '3000';
  browser = createBrowser(dataDir);
  runner = createToolRunner(dataDir);
  placeChrome(dataDir, chrome, sites);
});
after(async () => {
  if (chrome) await browser.remove();
  sites?.close();
  await lab.close();
});

/** The program in the tool process: sends several commands in turn and prints one answer per line. */
const TALK = `const { BROWSER_HOST: h, BROWSER_PORT: p, BROWSER_TAB: t } = process.env;
const at = 'ws://' + h + ':' + p + '/tab/' + t;
const open = (u) => new Promise((ok) => { const w = new WebSocket(u); w.onopen = () => ok(w); w.onerror = () => ok(null); });
const ws = await open(at);
let n = 0; const wait = new Map(); const seen = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); m.id ? wait.get(m.id)(m) : seen.push(m.method); };
const cmd = (method, params = {}) => new Promise((ok) => { wait.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
const go = async (url) => { seen.length = 0; const r = await cmd('Page.navigate', { url }); for (let i = 0; i < 100 && !r.error && !seen.includes('Page.loadEventFired'); i++) await new Promise((ok) => setTimeout(ok, 50)); return r.error?.message ?? 'ok'; };
const text = async () => { const r = await cmd('Runtime.evaluate', { expression: 'document.title + "|" + document.body.innerText', returnByValue: true }); return r.error?.message ?? r.result.result.value; };
const say = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x));
`;

const call = async (host: string, script: string) => {
  const files = [{ path: 'main.mjs', content: `${TALK}${script}\nprocess.exit();` }];
  const own = { env: {}, connect: {}, input: '', timeoutMs: 30_000, maxOutput: 100_000 };
  const r = await runner.run({ ...own, files, argv: ['node', 'main.mjs'], browser: { hosts: [host] } });
  assert.equal(r.code, 0, r.err);
  return r.out.trim().split('\n');
};
const who = async (host: string) =>
  (await call(host, `await go('https://${host}/'); say(await text());`))[0]?.split('|')[1];
/** Waits for an action in the view to take effect. */
const settled = () => new Promise((r) => setTimeout(r, 500));
/** Waits for the view to look as expected. */
async function shows(id: string, right: (shot: string) => boolean) {
  for (let i = 0; i < 50; i++) {
    if (right((await browser.shot(id)).jpeg)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail('the view never looked right');
}

it('CI must have Chrome', { skip: !process.env.CI }, () => assert.ok(chrome));

describe('a signed-in browser (INV-21)', {
  timeout: 180_000,
  skip: chrome ? false : 'this machine has no Chrome',
}, () => {
  it('does not start before an admin installs it, and says where to', async () => {
    await assert.rejects(call('a.test', ''), /浏览器组件尚未安装/);
    assert.ok(!existsSync(join(dataDir, 'browser')));
    await browser.install();
    assert.ok(browser.installed());
  });

  it('after an admin clicks, types and signs in through the view, calls can use it, and other websites are not affected', async () => {
    const { id } = await browser.open({ hosts: ['a.test'], url: 'https://a.test/login' });
    await shows(id, (s) => s.length > 1000);
    assert.equal(
      Buffer.from((await browser.shot(id)).jpeg, 'base64')
        .subarray(0, 2)
        .toString('hex'),
      'ffd8',
    );
    const click = (y: number) => [
      { k: 'move' as const, x: 0.1, y },
      ...(['down', 'up'] as const).map((k) => ({ k, x: 0.1, y })),
    ];
    await settled();
    await browser.input(id, [...click(0.1), { k: 'text', text: 'admix' }]);
    await browser.input(id, [
      { k: 'key', key: 'Backspace', code: 'Backspace', n: 8 },
      { k: 'text', text: 'n' },
      ...click(0.3),
    ]);
    await settled();
    assert.equal(await who('a.test'), 'who=admin');
    assert.equal(await who('b.test'), '没有');
    await browser.close(id);
    await assert.rejects(browser.shot(id), /已关闭/);
  });

  it('a call cannot go to other websites, read their cookies or touch other tabs', async () => {
    await call('b.test', `await go('https://b.test/set');`);
    const said = await call(
      'a.test',
      `say(await go('https://b.test/')); say(await go('file:///etc/passwd'));
       say((await cmd('Target.getTargets')).error.message); say((await cmd('Browser.getVersion')).error.message);
       await go('https://www.a.test/'); say((await cmd('Storage.getCookies')).result.cookies.map((c) => c.domain));
       await go('https://a.test/away'); say(await text());
       say(await go('https://a.test/')); say(await text());
       say((await open(at)) ? '又连上了' : '连不上');
       const base = 'http://' + h + ':' + p;
       for (const u of ['/open', '/json', '/json/version']) say((await fetch(base + u, { method: 'POST', body: '{"hosts":["b.test"]}' })).status + '');`,
    );
    assert.match(said[0] as string, /只能打开 a.test/);
    assert.match(said[1] as string, /只能打开 a.test/);
    assert.match(said[2] as string, /不允许 Target/);
    assert.match(said[3] as string, /不允许 Browser/);
    assert.deepEqual(said.slice(4), [
      ...['["a.test"]', '网页跳转到了 b.test，已停止操作', 'ok', 'a.test/|who=admin'],
      ...['连不上', '404', '404', '404'],
    ]);
  });

  it('the token and sign-in state are in the data directory, readable only by the service; no debugging port is open', () => {
    const at = join(dataDir, 'browser', 'at.json');
    const { secret } = JSON.parse(readFileSync(at, 'utf8'));
    const commands = readdirSync('/proc').flatMap((pid) => {
      try {
        return [readFileSync(`/proc/${pid}/cmdline`, 'utf8')];
      } catch {
        return [];
      }
    });
    const own = commands.filter((c) => c.includes(dataDir) && c.includes('--remote-debugging'));
    assert.ok(own.length > 0);
    assert.ok(own.every((c) => c.includes('--remote-debugging-pipe') && !c.includes('--remote-debugging-port')));
    assert.ok(!commands.some((c) => c.includes(secret)));
  });

  it('several calls at once each have their own tab', async () => {
    const all = ['a.test', 'b.test', 'c.test', 'a.test'].map((h, i) =>
      call(h, `await go('https://${h}/${i}'); await new Promise((ok) => setTimeout(ok, 500)); say(await text());`),
    );
    const got = (await Promise.all(all)).flat().map((s) => s.split('|')[0]);
    assert.deepEqual(got, ['a.test/0', 'b.test/1', 'c.test/2', 'a.test/3']);
  });

  it('a link that opens a new window opens in the same view, leaving no other window', async () => {
    const [a, b] = await Promise.all(
      ['login', 'new'].map((path) => browser.open({ hosts: ['a.test'], url: `https://a.test/${path}` })),
    );
    await settled();
    const { jpeg: want } = await browser.shot(b?.id as string);
    const id = a?.id as string;
    const before = await browser.shot(id);
    assert.notEqual(before.jpeg, want);
    assert.equal(before.moved, false, "the site's own redirect right after opening does not count");
    await browser.input(id, [
      { k: 'down', x: 0.1, y: 0.5 },
      { k: 'up', x: 0.1, y: 0.5 },
    ]);
    await shows(id, (s) => s === want);
    for (const t of [a, b]) await browser.close(t?.id as string);
  });

  it('exits when unused and stays signed in; signing out of one website does not affect others', async () => {
    const at = join(dataDir, 'browser', 'at.json');
    await until(() => !existsSync(at), 20_000, 'exits when unused');
    const left = () =>
      readdirSync('/proc').filter((pid) => {
        try {
          return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(join(dataDir, 'browser'));
        } catch {
          return false;
        }
      });
    await until(() => left().length === 0, 10_000, 'every Chrome process exits');
    assert.equal(await who('a.test'), 'who=admin');
    await browser.forget(['a.test']);
    assert.equal(await who('a.test'), '没有');
    assert.equal(await who('b.test'), 'who=b');
  });

  it('after removal, neither the program nor the sign-in state is left', async () => {
    await browser.remove();
    assert.ok(!existsSync(join(dataDir, 'browser')) && !existsSync(browser.file));
  });
});
