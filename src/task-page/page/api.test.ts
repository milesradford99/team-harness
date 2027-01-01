// D-96: how the task page tells people the result of an action: done, not done, offline, or signed out. The page runs
// in a browser, so its network and storage are replaced here.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import type { Refusal, Request } from '../protocol.ts';
import { answered, asked, hex, ID_BYTES, open, random, seal } from '../seal.ts';
import { call, now, Offline, SignedOut } from './api.ts';
import { canLeave, S } from './state.ts';

const [id, key] = [hex(random(16)), random(32)];
const store = new Map([['team-harness', JSON.stringify({ id, key: hex(key) })]]);
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null } });

type Said = { ok: true; tag?: string; value?: unknown } | { ok: false; why: Refusal; text: string };
let got: Request[] = [];
/** What the service answers. A status code means no body, and an error means no connection. */
function serve(...replies: (Said | number | Error)[]) {
  mock.method(globalThis, 'fetch', async (_: string, { body }: { body: Uint8Array }) => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'number') return new Response(null, { status: reply });
    const req = open(key, asked(id), body.subarray(ID_BYTES)) as Request;
    got.push(req);
    return new Response(seal(key, answered(id, req.op), { now: Date.now() + 3_600_000, ...reply }));
  });
}
beforeEach(() => {
  got = [];
});
afterEach(() => mock.restoreAll());
const list = () => call<string>({ do: 'list' });

it('success returns what the service sent; failure shows the reason the service gave; when a resend turns out to have counted already, it is not a failure', async () => {
  serve({ ok: true, value: '清单' });
  assert.equal(await list(), '清单');
  serve({ ok: false, why: 'no', text: '这件事已经处理过了' });
  await assert.rejects(list(), /这件事已经处理过了/);
  serve({ ok: false, why: 'repeat', text: '' });
  assert.deepEqual(await list(), { ok: true, text: '已收到' });
});

it("INV-20: with a wrong clock, sends once more using the service's time and a new ID; if that fails too, it gives the reason and stops", async () => {
  serve({ ok: false, why: 'clock', text: '时间不准' }, { ok: true, value: '清单' });
  assert.equal(await list(), '清单');
  assert.equal(got.length, 2);
  assert.notEqual(got[0]?.op, got[1]?.op);
  assert.ok(now() - Date.now() > 3_500_000, "uses the service's time from now on");
  got = [];
  serve({ ok: false, why: 'clock', text: '时间不准' });
  await assert.rejects(list(), /时间不准/);
  assert.equal(got.length, 2);
});

it('names the list it already has; when the service says it is still that one, the page goes on with it', async () => {
  serve({ ok: true, tag: 't1', value: ['一件'] });
  assert.deepEqual(await call({ do: 'list' }), ['一件']);
  serve({ ok: true, tag: 't1' });
  assert.deepEqual(await call({ do: 'list' }), ['一件']);
  serve({ ok: true, tag: 't2', value: [] });
  assert.deepEqual(await call({ do: 'list' }), []);
  assert.deepEqual(
    got.map((r) => r.have),
    [undefined, 't1', 't1'],
  );
  got = [];
  serve({ ok: true, tag: 't1', value: '甲' });
  await call({ do: 'open', id: 'reply:1' });
  await call({ do: 'open', id: 'reply:2' });
  assert.deepEqual(
    got.map((r) => r.have),
    [undefined, undefined],
    'another task is another question',
  );
});

it('retries after a short break; tells no connection, an expired sign-in and oversized content apart', async () => {
  serve(new Error('disconnected'), { ok: true, value: '清单' });
  assert.equal(await list(), '清单');
  serve(new Error('disconnected'));
  await assert.rejects(list(), Offline);
  serve(500);
  await assert.rejects(list(), Offline);
  serve(401);
  await assert.rejects(list(), SignedOut);
  serve(413);
  await assert.rejects(list(), /内容过长/);
  const saved = store.get('team-harness') as string;
  store.clear();
  await assert.rejects(list(), SignedOut);
  store.set('team-harness', saved);
});

it('Esc closes a popup first, then returns to the list on a phone; the right side of the three-column view is always open and does not count', () => {
  const at = (sheet: boolean, opened: boolean, wide: boolean) => {
    Object.assign(S, { sheet: sheet ? { kind: 'new' } : undefined, open: opened ? 'reply:1' : undefined, wide });
    return canLeave();
  };
  assert.deepEqual(
    [at(false, false, false), at(true, false, true), at(false, true, false), at(false, true, true)],
    [false, true, true, false],
  );
});
