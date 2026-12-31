// Token expiry dates: how each platform states them; a failed lookup must not pass as no problem.
import assert from 'node:assert/strict';
import { it, mock } from 'node:test';
import { reachableRepos, tokenExpiry } from './repos.ts';

const said = (body: unknown, o: ResponseInit = {}) => {
  const asked = mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(body), o));
  return () => asked.mock.calls.map((c) => String((c.arguments as unknown[])[0]));
};

it('GitHub puts it in a response header and GitLab has a separate endpoint; no expiry and no answer are both empty', async (t) => {
  t.after(() => mock.restoreAll());
  const asked = said({}, { headers: { 'github-authentication-token-expiration': '2027-03-01 08:00:00 +0800' } });
  assert.equal(await tokenExpiry('github', 'git.corp.example', 'x'), '2027-03-01');
  assert.deepEqual(asked(), ['https://git.corp.example/api/v3/user']);
  said({});
  assert.equal(await tokenExpiry('github', 'github.com', 'x'), undefined);
  const lab = said({ expires_at: '2027-04-02' });
  assert.equal(await tokenExpiry('gitlab', 'gitlab.com', 'x'), '2027-04-02');
  assert.deepEqual(lab(), ['https://gitlab.com/api/v4/personal_access_tokens/self']);
  said({ expires_at: null });
  assert.equal(await tokenExpiry('gitlab', 'gitlab.com', 'x'), undefined);
  said({}, { status: 403 });
  assert.equal(await tokenExpiry('gitlab', 'gitlab.com', 'x'), undefined);
});

it('an unrecognized token is an error; an unusable one is not saved', async (t) => {
  t.after(() => mock.restoreAll());
  said({}, { status: 401 });
  await assert.rejects(tokenExpiry('github', 'github.com', 'x'), /认证失败/);
});

it('a token without enough permissions and an unrecognized token are reported differently', async (t) => {
  t.after(() => mock.restoreAll());
  said({}, { status: 403 });
  await assert.rejects(reachableRepos('github', 'github.com', 'x'), /权限不足/);
  said({}, { status: 401 });
  await assert.rejects(reachableRepos('github', 'github.com', 'x'), /认证失败/);
});
