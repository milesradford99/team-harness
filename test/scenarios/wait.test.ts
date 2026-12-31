// Acceptance (D-70): after registering "wait for the PR's checks" the agent exits, leaves no processes in the sandbox
// and asks the model nothing more; when the checks have a result, the service wakes it to carry on, even after a
// restart in between. A PR it pushed and named in its answer needs no registration, and it carries on after a comment
// (D-110).
// Claude Code and Pi are real and both sandboxed; the model and code platform are mocks. Direct mode can only wait for
// a time.
//
// Needs Linux, bubblewrap, socat, ripgrep, git and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { until, untilGone } from '../support/brain.ts';
import { accessConfig, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const REPO = 'acme/order-service';
const lab = new Lab([
  [/The next step you wrote down/, 'woken'],
  [/有新的评审意见/, 'reviewed'],
  [/^让 Claude/, 'push-claude-code'],
  [/^让 Pi/, 'push-pi'],
  [/^用 Claude/, 'wait-claude-code'],
  [/^用 Pi/, 'wait-pi'],
]);
let forge: MockForge;
let path = '';

before(async () => {
  await lab.start('git', 'openssl');
  path = agentPath(lab);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const pr = (number: number) => ({ number, repo: REPO, title: 't', head: 'fix/x', base: 'main', body: '' });
  forge.pulls.push(pr(1), pr(2), { ...pr(3), head: 'by-claude-code' }, { ...pr(4), head: 'by-pi' });
  const push = (agent: string, n: number, tool: string) => {
    const command = `th-repo open order-service 2>/dev/null && cd projects/order-service && git checkout -qb by-${agent} && echo x >> README.md && git commit -qam fix && git push -q origin by-${agent}`;
    return [{ tool, input: { command } }, { text: `已提交 ${forge.url}/${REPO}/pull/${n}` }];
  };
  const input = (n: number) => ({
    ...{ what: 'checks', pr: `${forge.url}/${REPO}/pull/${n}`, minutes: 30, next: '没过就接着修' },
  });
  Object.assign(lab.scripts, {
    'wait-claude-code': [{ tool: 'mcp__team__wait', input: input(1) }, { text: 'PR 已提交，工具说：{{result}}' }],
    'wait-pi': [{ tool: 'wait', input: input(2) }, { text: 'PR 已提交，工具说：{{result}}' }],
    woken: [{ text: '看过了，已经修好' }],
    'push-claude-code': push('claude-code', 3, 'Bash'),
    'push-pi': push('pi', 4, 'bash'),
    reviewed: [{ text: '按意见改好了' }],
  });
});
after(() => lab.close(forge));

const start = (dataDir: string, agent: 'claude-code' | 'pi') =>
  lab.brain({
    ...{ dataDir, user: 'pm-bob', settings: { agent } },
    env: { ...lab.trust(forge), PATH: path, TH_LOOK_MS: '300' },
  });

describe("waits for a PR's checks and carries on by itself with the result", { timeout: 240_000 }, () => {
  for (const [agent, say, n] of [
    ['claude-code', '用 Claude 修好翻页，提个 PR', 1],
    ['pi', '用 Pi 修好翻页，提个 PR', 2],
  ] as const) {
    it(`${agent}: exits after registering, survives a restart, and carries on after a failure`, async () => {
      const dataDir = lab.dir('wt-');
      writeSecrets(dataDir, { gh: SECRET });
      setupAccess(dataDir, [accessConfig(forge, { key: 'gh', resources: [REPO] })], ['open terminal:main']);
      forge.checks.set(n, null);
      const a = start(dataDir, agent);
      a.send(say);
      await a.waitFor(new RegExp(` 机器人: ⏸ 等待中：PR #${n} 的检查，最晚到`));
      assert.match(a.output, /工具说：Registered/);
      const key = String(rows(dataDir, 'SELECT session_key FROM topics')[0]?.session_key);
      // The session ID is a hash of the thread, and the main thread in other test files has the same one, so include
      // the data directory to match only our own.
      await untilGone(`${dataDir}/s/${key}`, 10_000, '等的时候不留进程');
      const asked = lab.mock.requests.length;
      const looked = forge.requests.length;
      await until(() => forge.requests.length > looked + 8, 20_000, 'the service looks by itself');
      assert.equal(lab.mock.requests.length, asked, 'the model is not asked while waiting');
      assert.ok(forge.requests.every((r) => r.authOk));
      a.kill('SIGTERM');
      await a.exited;

      const b = start(dataDir, agent);
      await until(() => b.errors.includes('已启动'), 20_000, 'is up');
      forge.checks.set(n, 'failure');
      await b.waitFor(/看过了，已经修好/, 60_000);
      const raw = lab.mock.requests.at(-1)?.raw ?? '';
      assert.match(raw, new RegExp(`PR #${n} 的检查未通过`));
      assert.match(raw, /PR 已提交/, 'carries on the original conversation');
      assert.deepEqual(
        rows(dataDir, 'SELECT message_id, status FROM turns ORDER BY id').map((r) => [
          String(r.message_id).split(':')[0],
          r.status,
        ])[1],
        ['wake', 'done'],
      );
      b.kill('SIGTERM');
      await b.exited;
    });
  }

  for (const [agent, say, n] of [
    ['claude-code', '让 Claude 修好翻页，提个 PR', 3],
    ['pi', '让 Pi 修好翻页，提个 PR', 4],
  ] as const) {
    it(`${agent}: a PR it pushed and opened is followed without registering, and it carries on after a comment from a repository member`, async () => {
      const dataDir = lab.dir('fl-');
      writeSecrets(dataDir, { gh: SECRET });
      const grants = ['open terminal:main', `grant terminal:pm-bob write github/${REPO}`];
      setupAccess(dataDir, [accessConfig(forge, { key: 'gh', resources: [REPO] })], grants);
      const b = start(dataDir, agent);
      b.send(say);
      await b.waitFor(new RegExp(`正在关注 PR #${n}`), 60_000);
      const user = { login: 'amy', type: 'User' };
      const at = new Date().toISOString();
      forge.comments.set(n, [{ id: 1, user, created_at: at, author_association: 'MEMBER', body: 'REVIEW-BODY' }]);
      await b.waitFor(/按意见改好了/, 60_000);
      const raw = lab.mock.requests.at(-1)?.raw ?? '';
      assert.match(raw, new RegExp(`PR #${n} 有新的评审意见`));
      assert.match(raw, /git push -q origin by-/, 'carries on the original conversation');
      assert.doesNotMatch(
        raw,
        /REVIEW-BODY/,
        'the agent reads the comment itself; the service does not pass on its content',
      );
      const [w] = rows(dataDir, 'SELECT kind, follow, status FROM waits');
      assert.deepEqual([w?.kind, w?.follow, w?.status], ['follow', 1, 'waiting'], 'keeps following after handling it');
      b.kill('SIGTERM');
      await b.exited;
    });
  }
});
