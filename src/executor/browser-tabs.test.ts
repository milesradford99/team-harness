// D-93, INV-21: how actions on the sign-in view become browser commands, and who may use a tab. Real Chrome is in the
// scenario tests browser and site-login.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Chrome, ChromeEvent } from './browser-chrome.ts';
import { Tabs } from './browser-tabs.ts';

function fake() {
  const sent: [method: string, params: Record<string, unknown>][] = [];
  let hear: (e: ChromeEvent) => void = () => {};
  const chrome = {
    onEvent: (f: typeof hear) => {
      hear = f;
    },
    send: async (method: string, params: Record<string, unknown> = {}) => {
      sent.push([method, params]);
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      return { cssVisualViewport: { clientWidth: 1000, clientHeight: 500 } };
    },
  } as unknown as Chrome;
  const jump = (parentId?: string) =>
    hear({ method: 'Page.frameNavigated', sessionId: 's', params: { frame: { url: 'https://a.test/in', parentId } } });
  return { tabs: new Tabs(chrome), sent, jump };
}

it('clicks are scaled to the view size and clamped to its edge; only Enter adds a newline, other keys type nothing extra', async () => {
  const { tabs, sent } = fake();
  const id = await tabs.open({ hosts: ['a.test'], url: 'https://a.test/' });
  sent.length = 0;
  const key = { k: 'key' as const, code: '', n: 1 };
  await tabs.input(id, [
    { k: 'down', x: 0.5, y: 2 },
    { ...key, key: 'Enter' },
    { ...key, key: 'Tab' },
    { k: 'text', text: '验证码' },
  ]);
  const [, down, enter, , tab, , text] = sent.map(([, p]) => p);
  assert.deepEqual([down?.x, down?.y], [500, 500]);
  assert.equal(enter?.text, '\r');
  assert.ok(!('text' in (tab ?? {})));
  assert.equal(text?.text, '验证码');
});

it('INV-21: the view for admins cannot run commands, and a tab for calls has no view; one that was never opened has neither', async () => {
  const { tabs } = fake();
  const shown = await tabs.open({ hosts: ['a.test'], url: 'https://a.test/' });
  const used = await tabs.open({ hosts: ['a.test'] });
  assert.deepEqual(
    [shown, used, 'guess'].map((id) => tabs.canLink(id)),
    [false, true, false],
  );
  await assert.rejects(tabs.input(used, []), /登录画面已关闭/);
});

it("a jump is reported only once: the site's own redirect to its sign-in page right after opening does not count, nor do small frames inside the page; only after a click or a little while", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const { tabs, jump } = fake();
  const o = { hosts: ['a.test'], url: 'https://a.test/' };
  const id = await tabs.open(o);
  jump();
  await tabs.input(id, [{ k: 'move', x: 0, y: 0 }]);
  jump();
  assert.equal(tabs.moved(id), false);
  t.mock.timers.tick(6_000);
  jump('main');
  assert.equal(tabs.moved(id), false);
  jump();
  assert.deepEqual([tabs.moved(id), tabs.moved(id)], [true, false]);
  jump();
  assert.equal(tabs.moved(id), false, 'does not check again and again');
  tabs.close(id);
  const again = await tabs.open(o);
  await tabs.input(again, [{ k: 'text', text: 'x' }]);
  jump();
  assert.equal(tabs.moved(again), true, 'no waiting after typing');
});
