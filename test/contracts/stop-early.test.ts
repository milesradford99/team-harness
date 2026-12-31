// Executor contract: when Stop is clicked while the working directory is being prepared, the agent does not start
// (INV-09). Preparing may fetch repositories, which takes a while.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import type { TurnEvent } from '../../src/contracts/index.ts';
import { createExecutor, Snapshots } from '../../src/executor/index.ts';

for (const agent of ['claude-code', 'pi'] as const) {
  it(`INV-09, ${agent}: stopping during the preparation starts no process and ends at once, and the session is still there`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'th-stop-'));
    try {
      const executor = createExecutor({
        ...{ dataDir, agent, projectsUrl: '', snapshots: new Snapshots({ dataDir, log: () => {} }) },
        run: { direct: { line: false, team: { toolsUrl: '', proxy: () => '', hosts: () => [], trust: '' } } },
      });
      const events: TurnEvent[] = [];
      const turn = executor.runTurn({
        ...{ sessionKey: 'k', turnId: 1, prompt: '查一下', resume: 'before', signal: AbortSignal.abort() },
        commander: { channel: 'terminal', id: 'pm-bob', name: 'pm-bob' },
      });
      for await (const e of turn) events.push(e);
      assert.deepEqual(events, [{ type: 'ended', sessionId: 'before', outcome: 'stopped' }]);
      assert.equal(existsSync(join(dataDir, 's/k/runner.json')), false, 'the runner was never started');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
}
