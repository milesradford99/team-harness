// Accounts with their own sign-in (D-78, D-92): which URL people may be given, and what proves the sign-in worked. Real
// sign-ins are in own-login and antigravity-login.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { remember } from './antigravity-login.ts';
import { isLink } from './claude-login.ts';

it('Claude: only the authorization page on the official domain; lookalike domains and other official pages do not count', () => {
  for (const ok of ['https://claude.ai/oauth/authorize?code=1', 'https://platform.claude.com/oauth/authorize'])
    assert.ok(isLink(new URL(ok)), ok);
  for (const bad of [
    'https://claude.ai/settings',
    'https://evil.example/oauth/authorize',
    'https://claude.ai.evil.example/oauth/authorize',
    'https://notclaude.ai/oauth/authorize',
  ])
    assert.ok(!isLink(new URL(bad)), bad);
});

it("Google: it fails unless the credentials were saved in this account's own directory; only then is the account recorded", () => {
  const home = mkdtempSync(join(tmpdir(), 'th-agy-'));
  try {
    assert.throws(() => remember(home, 'Logged in as a@b.com'), /登录没有保存在该账号自己的目录中/);
    mkdirSync(join(home, 'antigravity-cli'));
    writeFileSync(join(home, 'antigravity-cli/antigravity-oauth-token'), 'x');
    remember(home, 'Logged in as a@b.com.');
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'account.json'), 'utf8')), { email: 'a@b.com' });
  } finally {
    rmSync(home, { recursive: true });
  }
});
