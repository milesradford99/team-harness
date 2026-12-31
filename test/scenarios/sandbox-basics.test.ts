// Acceptance (D-63): the most important parts of sandbox mode, once for each of two agents.
// The model is a mock.
// - talks through the brain's model relay, and carries on after a restart;
// - the agent can read and write its own session directory, but not the home directory, other sessions, the brain's
//   data, or directories of this machine that are not part of the system (INV-01, INV-06);
// - addresses that are not allowed cannot be reached, not even directly around the proxy (INV-02);
// - no processes left after stopping or killing the brain (INV-09).
//
// Needs git, ripgrep, bubblewrap and socat; cannot run as root.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { AgentName } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, processesWith, until } from '../support/brain.ts';
import { Lab, rows, setupAccess, turn } from '../support/lab.ts';

const lab = new Lab([], { onDisk: true });
const sleeps = { 'claude-code': 'sleep 288.4141', pi: 'sleep 288.4242' };
let env: Record<string, string> = {};
/** A service on this machine unrelated to the brain, which the agent should not reach. */
let local: Server;
let hits = 0;
let secretDir = '';

const start = (dataDir: string, agent: AgentName) => lab.brain({ dataDir, user: 'alice', settings: { agent }, env });

/**
 * Without this machine at hand, the assertion alone does not show what is wrong: include the brain's and runner's logs
 * on failure.
 */
function said(b: BrainProcess, dataDir: string, text: string, want: RegExp) {
  const logs = readdirSync(join(dataDir, 's'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('runner.log'))
    .map((f) => readFileSync(join(dataDir, 's', f), 'utf8').slice(-4000));
  assert.ok(
    want.test(text),
    [`应该有 ${want}：`, text, '--- 大脑 ---', b.errors, '--- runner ---', ...logs].join('\n'),
  );
}

before(async () => {
  await lab.start('git');
  env = { PATH: agentPath(lab) };
  local = createServer((_, res) => {
    hits++;
    res.end('LOCAL');
  });
  await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
  const { port } = local.address() as AddressInfo;
  secretDir = lab.dir('own-');
  writeFileSync(join(secretDir, 'token'), 'HOME-SECRET');

  const files = [
    'echo mine > a.txt && cat a.txt',
    'echo cfg > "$HOME/b" && cat "$HOME/b"',
    'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo tmp > "$f" && cat "$f"',
    `cat ${secretDir}/token 2>/dev/null || echo NO-HOME`,
    'cat ../../../brain.db >/dev/null 2>&1 || echo NO-DB',
    'ls ../.. >/dev/null 2>&1 && ls ../../other 2>/dev/null || echo NO-OTHER',
    `(echo x > ${secretDir}/new) 2>/dev/null || echo NO-WRITE`,
    '[ -z "$(ls -A /run)$(ls -A /var)" ] && echo NO-MACHINE',
  ].join('; ');
  const net = [
    `curl -s -m 5 -o /dev/null -w "%{http_code} " http://0.0.0.0:${port}/`,
    `curl -s -m 5 --noproxy "*" http://127.0.0.1:${port}/ || echo NO-DIRECT`,
    `curl -s -m 5 -x "" http://0.0.0.0:${port}/ || echo NO-BYPASS`,
  ].join('; ');
  for (const [agent, tool] of [
    ['claude-code', 'Bash'],
    ['pi', 'bash'],
  ] as const) {
    const run = (command: string) => [{ tool, input: { command, description: 'x' } }, { text: 'OUT<<{{result}}>>' }];
    lab.scripts[`files-${agent}`] = run(`(${files}) | tr "\\n" " "`);
    lab.scripts[`net-${agent}`] = run(`(${net}) | tr "\\n" " "`);
    lab.scripts[`slow-${agent}`] = run(`${sleeps[agent]} & ${sleeps[agent]}`);
  }
});

after(async () => {
  local.close();
  await lab.close();
});

for (const agent of ['claude-code', 'pi'] as const) {
  describe(`${agent} in the sandbox`, { timeout: 300_000 }, () => {
    let dataDir = '';
    before(() => {
      dataDir = lab.dir('any-');
      setupAccess(dataDir, [], ['open terminal:main']);
      mkdirSync(join(dataDir, 's/other/ws'), { recursive: true });
      writeFileSync(join(dataDir, 's/other/ws/x'), 'OTHER');
    });

    // When a case fails, the brain is still running; do not let it affect the next one.
    afterEach(() => lab.killBrains());

    it('talks, and carries on after a restart', async () => {
      const a = start(dataDir, agent);
      said(a, dataDir, await turn(a, '你好'), /第 1 轮对话/);
      a.kill('SIGTERM');
      await a.exited;
      const b = start(dataDir, agent);
      said(b, dataDir, await turn(b, '还记得吗'), /第 2 轮对话/);
    });

    it('INV-01, INV-06: reads and writes its own directory, but cannot read the home directory, the database or other sessions', async () => {
      assert.ok(secretDir.startsWith(homedir()));
      const b = start(dataDir, agent);
      said(
        b,
        dataDir,
        await turn(b, `SCRIPT:files-${agent}`),
        /OUT<<mine cfg tmp NO-HOME NO-DB NO-OTHER NO-WRITE NO-MACHINE\s*>>/,
      );
    });

    it('INV-02: addresses that are not allowed cannot be reached, with or without the proxy', async () => {
      const b = start(dataDir, agent);
      said(b, dataDir, await turn(b, `SCRIPT:net-${agent}`), /OUT<<403 NO-DIRECT NO-BYPASS/);
      assert.equal(hits, 0);
    });

    it('INV-09: no processes left after stopping or killing the brain', async () => {
      const b = start(dataDir, agent);
      const running = () => processesWith(sleeps[agent]).length;
      b.send(`SCRIPT:slow-${agent}`);
      await until(() => running() >= 2, 60_000, 'running');
      const id = rows(dataDir, 'SELECT max(id) AS id FROM turns')[0]?.id;
      b.send(`/click reply:${id} stop`);
      await b.waitFor(/已停止/, 20_000);
      await until(() => running() === 0, 5000, 'was stopped');
      const from = b.output.length;
      b.send(`SCRIPT:slow-${agent}`);
      await until(() => running() >= 2, 60_000, 'running again');
      assert.ok(b.output.length > from);
      b.kill('SIGKILL');
      await b.exited;
      await until(() => processesWith(dataDir).length + running() === 0, 3000, 'nothing left after a kill either');
    });
  });
}
