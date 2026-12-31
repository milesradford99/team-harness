// Contract tests: watching a pull request (D-70). The platform is fake, with answers in the format of GitHub's official
// docs.
// Only connected repositories that allow these endpoints can be watched (INV-02); while nothing changes, requests carry
// the marker from last time.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Issuers } from './issuers.ts';
import { presetSystem } from './presets.ts';
import { createSystems, parseSystem, type Systems } from './systems.ts';
import { createWatcher } from './watch.ts';

const PR = 'https://github.com/Acme/web/pull/7';
const PULL = {
  ...{ state: 'open', merged: false, mergeable: true, created_at: '2026-12-28T01:00:00Z' },
  ...{ head: { sha: 'abc', ref: 'fix/page' }, user: { login: 'team' } },
};
const run = (status: string, conclusion: string | null = null) => ({ status, conclusion });

describe('watching a pull request', () => {
  const real = globalThis.fetch;
  let systems: Systems;
  let pages: Record<string, unknown>;
  let asked: { url: string; headers: Record<string, string> }[];
  /** When not empty, the platform always answers this. */
  let refuse: Response | undefined;

  beforeEach(() => {
    systems = createSystems(new DatabaseSync(':memory:'));
    systems.connect(presetSystem('github', { resources: ['acme/web'], key: 'gh' }), 'cli:test');
    pages = {
      '/repos/acme/web/pulls/7': PULL,
      '/repos/acme/web/pulls/7/reviews': [],
      '/repos/acme/web/issues/7/comments': [],
      '/repos/acme/web/pulls/7/comments': [],
      '/repos/acme/web/commits/abc/check-runs': { check_runs: [] },
      '/repos/acme/web/commits/abc/status': { state: 'pending', total_count: 0 },
    };
    asked = [];
    refuse = undefined;
    globalThis.fetch = (async (input: string, init: { headers: Record<string, string> }) => {
      const url = new URL(input);
      asked.push({ url: input, headers: init.headers });
      if (refuse) return refuse.clone();
      const all = pages[url.pathname];
      if (all === undefined) return new Response('{}', { status: 404 });
      const at = (Number(url.searchParams.get('page') ?? 1) - 1) * 100;
      const body = JSON.stringify(Array.isArray(all) ? all.slice(at, at + 100) : all);
      const etag = `"${body.length}-${body.slice(0, 40)}"`.replace(/[^\x20-\x7e]/g, '');
      if (init.headers['if-none-match'] === etag) return new Response(null, { status: 304 });
      return new Response(body, { status: 200, headers: { etag } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });
  const watcher = () => createWatcher(systems, new Issuers((n) => (n === 'gh' ? 'tok' : undefined)));
  const look = async (w = watcher()) => w.look(w.find(PR) as NonNullable<ReturnType<typeof w.find>>);

  it('recognizes URLs; hosts that are not connected, other platforms and malformed ones are refused (INV-02)', () => {
    const w = watcher();
    assert.deepEqual(w.find(`${PR}/files#x`), { ref: { system: 'github', name: 'acme/web' }, number: 7, url: PR });
    for (const bad of [
      'https://evil.test/acme/web/pull/7',
      'http://github.com/acme/web/pull/7',
      'https://github.com/acme/web/issues/7',
      'https://github.com/acme/../x/pull/7',
      'https://github.com@evil.test/acme/web/pull/7',
    ])
      assert.equal(w.find(bad), undefined, bad);
    const gitlab = presetSystem('gitlab', { resources: ['acme/web'] });
    systems.connect(gitlab, 'cli:test');
    assert.equal(w.find('https://gitlab.com/acme/web/pull/7'), undefined);
    // Once an admin removes the endpoint for checks from the access configuration, they cannot be watched.
    const cut = presetSystem('github', { resources: ['acme/web'], key: 'gh' });
    systems.connect(parseSystem({ ...cut, routes: cut.routes.filter((r) => !r.path.includes('check-runs')) }), 'cli:t');
    assert.equal(w.find(PR), undefined);
  });

  it('check runs and commit statuses count together; none at all does not count as passed', async () => {
    const runs = '/repos/acme/web/commits/abc/check-runs';
    const status = '/repos/acme/web/commits/abc/status';
    const cases: [unknown[], object, string][] = [
      [[], { state: 'pending', total_count: 0 }, 'none'],
      [[run('completed', 'success'), run('in_progress')], { state: 'pending', total_count: 0 }, 'running'],
      [[run('completed', 'success'), run('completed', 'skipped')], { state: 'pending', total_count: 0 }, 'passed'],
      [[run('completed', 'success'), run('completed', 'timed_out')], { state: 'pending', total_count: 0 }, 'failed'],
      [[run('completed', 'success')], { state: 'pending', total_count: 1 }, 'running'],
      [[], { state: 'success', total_count: 1 }, 'passed'],
      [[run('completed', 'success')], { state: 'failure', total_count: 2 }, 'failed'],
    ];
    for (const [check_runs, s, want] of cases) {
      pages[runs] = { check_runs };
      pages[status] = s;
      assert.equal((await look()).checks, want, JSON.stringify([check_runs, s]));
    }
  });

  it('tells merged, closed and conflicting apart; does not guess while the platform has not worked out conflicts', async () => {
    const pull = '/repos/acme/web/pulls/7';
    assert.deepEqual(await look(), {
      ...{ state: 'open', checks: 'none', conflict: false, feedback: [] },
      ...{ head: { sha: 'abc', branch: 'fix/page' }, createdAt: Date.parse(PULL.created_at) },
    });
    pages[pull] = { ...PULL, mergeable: false };
    assert.equal((await look()).conflict, true);
    pages[pull] = { ...PULL, mergeable: null };
    assert.equal((await look()).conflict, undefined);
    pages[pull] = { ...PULL, state: 'closed', merged: true };
    assert.equal((await look()).state, 'merged');
    pages[pull] = { ...PULL, state: 'closed' };
    assert.equal((await look()).state, 'closed');
  });

  it('collects reviews, comments and line comments, over several pages too; notes whether the author is a member, whether there is text, and whether it is the account that submitted it', async () => {
    const at = '2026-12-28T02:00:00Z';
    const by = (login: string, more: object = {}) => ({
      user: { login, type: 'User' },
      author_association: 'MEMBER',
      body: '改一下',
      ...more,
    });
    pages['/repos/acme/web/pulls/7/reviews'] = [
      { id: 1, submitted_at: at, state: 'APPROVED', ...by('amy', { body: '' }) },
      { id: 2, submitted_at: at, state: 'DISMISSED', ...by('amy') },
      { id: 3, state: 'PENDING', ...by('amy') },
    ];
    pages['/repos/acme/web/issues/7/comments'] = [
      ...Array.from({ length: 130 }, (_, i) => ({ id: 100 + i, created_at: at, ...by('team') })),
      { id: 1, created_at: at, ...by('passerby', { author_association: 'NONE' }) },
    ];
    pages['/repos/acme/web/pulls/7/comments'] = [
      {
        id: 1,
        pull_request_review_id: 9,
        created_at: at,
        ...by('bot', { author_association: 'NONE', user: { login: 'bot', type: 'Bot' } }),
      },
    ];
    const { feedback } = await look();
    const short = (id: string) => {
      const f = feedback.find((x) => x.id === id);
      assert.equal(f?.at, Date.parse(at));
      return [f?.kind, f?.empty, f?.trusted, f?.byAuthor];
    };
    assert.equal(feedback.length, 133, 'dismissed and pending ones do not count');
    assert.deepEqual(short('r1'), ['review', true, true, false]);
    assert.deepEqual(short('c100'), ['comment', false, true, true]);
    assert.deepEqual(short('c1'), ['comment', false, false, false]);
    assert.deepEqual(short('l1'), ['comment', false, true, false]);
  });

  it('when a check of the same name ran again, the cancelled run before it does not count; without another run it counts as failed', async () => {
    const runs = '/repos/acme/web/commits/abc/check-runs';
    const named = (id: number, name: string, conclusion: string) => ({ id, name, ...run('completed', conclusion) });
    pages[runs] = { check_runs: [named(2, 'rules', 'success'), named(1, 'rules', 'cancelled')] };
    assert.equal((await look()).checks, 'passed');
    pages[runs] = { check_runs: [named(2, 'rules', 'cancelled'), named(1, 'rules', 'success')] };
    assert.equal((await look()).checks, 'failed');
    pages[runs] = { check_runs: [named(2, 'rules', 'success'), named(1, 'rules', 'failure')] };
    assert.equal(
      (await look()).checks,
      'failed',
      'a real failure is not ignored because of a shared name: they may be two workflows',
    );
  });

  it('counts as not started only when every failure is one the platform never started', async () => {
    const [runs, status] = ['/repos/acme/web/commits/abc/check-runs', '/repos/acme/web/commits/abc/status'];
    const failed = (id: number, annotations_count = 1) => ({
      id,
      ...run('completed', 'failure'),
      output: { annotations_count },
    });
    const because = (id: number, message: string) => {
      pages[`/repos/acme/web/check-runs/${id}/annotations`] = [{ message }];
    };
    // Copied from what GitHub returned for a real PR (docs/evidence.md).
    because(
      1,
      'The job was not started because recent account payments have failed or your spending limit needs to be increased.',
    );
    because(2, 'Process completed with exit code 1.');
    pages[runs] = { check_runs: [failed(1), run('completed', 'success')] };
    assert.equal((await look()).checks, 'unstarted');
    pages[runs] = { check_runs: [failed(1), failed(2)] };
    assert.equal((await look()).checks, 'failed');
    pages[runs] = { check_runs: [failed(3, 0)] };
    assert.equal((await look()).checks, 'failed');
    pages[runs] = { check_runs: [failed(1)] };
    pages[status] = { state: 'failure', total_count: 1 };
    assert.equal((await look()).checks, 'failed', 'the other kind of check really failed');
  });

  it('after rate limiting, does not ask again before the time the platform gave', async () => {
    const w = watcher();
    refuse = new Response('{}', { status: 403, headers: { 'retry-after': '1' } });
    await assert.rejects(look(w), /返回 403/);
    refuse = undefined;
    const n = asked.length;
    await assert.rejects(look(w), /调用次数已达上限/);
    assert.equal(asked.length, n);
    await new Promise((r) => setTimeout(r, 1050));
    assert.equal((await look(w)).state, 'open');
    refuse = new Response('{}', { status: 403 });
    await assert.rejects(look(w), /返回 403/);
    refuse = undefined;
    assert.equal((await look(w)).state, 'open', 'missing permission is not rate limiting');
  });

  it('credentials go only to the API host; the second request carries the marker, and no change means the last answer is used', async () => {
    const w = watcher();
    const first = await look(w);
    const n = asked.length;
    assert.ok(asked.every((a) => a.url.startsWith('https://api.github.com/repos/acme/web/')));
    assert.ok(asked.every((a) => a.headers.authorization === 'Bearer tok'));
    assert.deepEqual(await look(w), first);
    assert.ok(asked.slice(n).every((a) => a.headers['if-none-match']));
  });

  it('disabled and not found both throw the reason, without any credential in it', async () => {
    const w = watcher();
    const c = w.find(PR) as NonNullable<ReturnType<typeof w.find>>;
    delete pages['/repos/acme/web/pulls/7'];
    await assert.rejects(w.look(c), /github 返回 404/);
    systems.setOff('github', true, 'cli:test');
    await assert.rejects(w.look(c), /已停用/);
  });
});
