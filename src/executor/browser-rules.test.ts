// INV-21: in the browser, a call can use only the listed commands, visit and read only its own site, and upload only
// files sent with the command.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { chromeFlags } from './browser-chrome.ts';
import { checkCommand, knows, onlyOwn, onSite } from './browser-rules.ts';

const SITES = ['zhihu.com'];
const say = (method: string, params: object = {}, more: object = {}) =>
  JSON.stringify({ id: 1, method, params, ...more });

describe('rules for browser tabs (INV-21)', () => {
  it('the token must match exactly: missing, same length but wrong, half right and too long are all refused', () => {
    assert.ok(knows('Bearer s3cret', 's3cret'));
    for (const bad of [
      undefined,
      '',
      's3cret',
      'Bearer ',
      'Bearer s3creT',
      'Bearer s3c',
      'Bearer s3crets',
      'bearer s3cret',
    ])
      assert.ok(!knows(bad, 's3cret'), String(bad));
  });

  it('URLs are compared by full hostname; subdomains count, lookalikes do not', () => {
    for (const url of ['https://zhihu.com/', 'https://www.zhihu.com/hot?x=1', 'about:blank'])
      assert.ok(onSite(url, SITES), url);
    for (const url of [
      ...['https://evilzhihu.com/', 'https://zhihu.com.evil.com/', 'https://evil.com/zhihu.com', 'http://zhihu.com/'],
      ...['https://zhihu.com@evil.com/', 'file:///etc/passwd', 'chrome://settings', 'javascript:1', 'data:,x', ''],
    ])
      assert.ok(!onSite(url, SITES), url);
  });

  it('commands not on the list, for another tab or to another site are refused, and the error carries the ID', () => {
    assert.equal(checkCommand(say('Runtime.evaluate'), SITES, undefined).method, 'Runtime.evaluate');
    assert.equal(checkCommand(say('Page.navigate', { url: 'https://www.zhihu.com' }), SITES, undefined).id, 1);
    for (const text of [
      ...['Target.getTargets', 'Target.attachToTarget', 'Browser.close', 'Storage.setCookies'].map((m) => say(m)),
      ...['Fetch.enable', 'Network.setCookie', 'IO.read'].map((m) => say(m)),
      say('Runtime.evaluate', {}, { sessionId: 'other' }),
      say('Page.navigate', { url: 'https://weibo.com/' }),
      say('Page.navigate', { url: 'file:///etc/passwd' }),
    ])
      assert.throws(() => checkCommand(text, SITES, undefined), { id: 1 }, text);
    assert.throws(() => checkCommand('不是 JSON', SITES, undefined));
  });

  it('only files sent with the command can be uploaded, not links that point elsewhere', () => {
    const [dir, out] = [mkdtempSync(join(tmpdir(), 'p-')), mkdtempSync(join(tmpdir(), 'q-'))];
    try {
      writeFileSync(join(dir, 'a.png'), '');
      writeFileSync(join(out, 'secret'), '');
      symlinkSync(join(out, 'secret'), join(dir, 'link.png'));
      const upload = (files: string[], at?: string) =>
        checkCommand(say('DOM.setFileInputFiles', { files }), SITES, at ?? undefined);
      assert.ok(upload([join(dir, 'a.png')], dir));
      for (const f of [join(out, 'secret'), join(dir, 'link.png'), join(dir, 'none'), dir, '/etc/passwd'])
        assert.throws(() => upload([join(dir, 'a.png'), f], dir), /只能上传/, f);
      assert.throws(() => upload([join(dir, 'a.png')]), /只能上传/);
    } finally {
      for (const d of [dir, out]) rmSync(d, { recursive: true });
    }
  });

  it('answers contain no cookies of other sites', () => {
    const cookies = ['.zhihu.com', 'www.zhihu.com', '.weibo.com', 'evilzhihu.com'].map((domain) => ({ domain }));
    const own = { cookies: [{ domain: '.zhihu.com' }, { domain: 'www.zhihu.com' }] };
    assert.deepEqual(onlyOwn('Storage.getCookies', { cookies }, SITES), own);
    assert.deepEqual(onlyOwn('Network.getCookies', { cookies }, SITES), own);
  });

  it('without a network line the proxy is off, with one its proxy is reused, and signs of automation are hidden (D-93)', () => {
    const plain = chromeFlags('/tmp/p');
    assert.ok(plain.includes('--no-proxy-server'));
    assert.ok(plain.includes('--disable-blink-features=AutomationControlled'));
    assert.ok(!plain.some((f) => f.startsWith('--proxy-server=')));
    const proxied = chromeFlags('/tmp/p', 'http://127.0.0.1:7890');
    assert.ok(proxied.includes('--proxy-server=http://127.0.0.1:7890'));
    assert.ok(!proxied.includes('--no-proxy-server'));
  });
});
