// Contract tests for D-105 and D-107: a scheduled task can have its own model, and some quotas cover only certain
// models. When its model runs out, the bot's own tasks must not suffer; when the bot's runs out, the scheduled task
// must not be held up. Account state is real; the executor is fake.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import type { Executor, TurnRequest } from '../contracts/index.ts';
import { pickOf } from './account-pick.ts';
import { switching } from './account-switch.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-am-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));
const [FIRST, SPARE] = ['claude', 'claude-00000000000000b2'];
const [OWN, OTHER] = ['claude-sonnet-5-5', 'claude-opus-5-5'];

/** out: which model of which account has run out. */
function scene({ auto = false } = {}) {
  const db = new DatabaseSync(':memory:');
  const direct = { account: FIRST, model: OWN, spares: [SPARE], ...(auto ? { autoSwitch: true } : {}) };
  const pick = pickOf(db, { id: undefined, settings: { channel: 'terminal', direct } });
  assert.ok(pick);
  const out = new Set<string>();
  const asked: string[] = [];
  const open = (account: string) =>
    ({
      async *runTurn({ model }: TurnRequest) {
        const kind = (model?.name ?? OWN).includes('opus') ? 'opus' : 'sonnet';
        asked.push(`${account} ${kind}`);
        const said = `${kind} 的每周额度已用完`;
        const spent = { resetsAt: Date.now() + 3600_000, models: kind };
        if (out.has(`${account} ${kind}`)) yield { type: 'ended', outcome: 'error', error: said, said, spent };
        else yield { type: 'ended', outcome: 'ok' };
      },
    }) as unknown as Executor;
  const executor = switching({ ...{ dataDir, db, agent: 'claude-code', pick, model: OWN, known: () => [] }, open });
  const run = async (sessionKey: string, model?: string) => {
    const req = { sessionKey, ...(model ? { model: { name: model } } : {}) } as TurnRequest;
    for await (const _ of executor.runTurn(req));
  };
  return { pick, out, asked, run };
}

describe('D-105, D-107: scheduled tasks with their own model, and account quotas', () => {
  it("when its model runs out, it waits for the reset by itself without more requests or asking an admin; the bot's other tasks keep using the preferred account", async () => {
    const { pick, out, asked, run } = scene();
    out.add(`${FIRST} opus`);
    await run('job', OTHER);
    const now = pick.state('job', OTHER);
    assert.ok(!now.ready);
    assert.match(now.said, /opus 的每周额度已用完/);
    assert.equal(now.asking, false);
    await run('job2', OTHER);
    assert.deepEqual(asked, [`${FIRST} opus`]);
    assert.deepEqual(pick.state('chat'), { ready: true, spare: false });
    assert.equal(pick.asking, undefined);
    await run('chat');
    assert.equal(asked.at(-1), `${FIRST} sonnet`);
  });

  it("when set to automatic, only it moves to the backup account; the bot's other tasks do not", async () => {
    const { pick, out, asked, run } = scene({ auto: true });
    out.add(`${FIRST} opus`);
    await run('job', OTHER);
    await run('job', OTHER);
    await run('chat');
    assert.deepEqual(asked, [`${FIRST} opus`, `${SPARE} opus`, `${FIRST} sonnet`]);
    assert.equal(pick.switched, undefined);
  });

  it("when the bot's own model runs out but its model has not, the other tasks wait for an admin and it runs as usual", async () => {
    const { pick, out, asked, run } = scene();
    out.add(`${FIRST} sonnet`);
    await run('chat');
    const now = pick.state('chat');
    assert.ok(!now.ready && now.asking);
    await run('job', OTHER);
    assert.equal(asked.at(-1), `${FIRST} opus`);
  });
});
