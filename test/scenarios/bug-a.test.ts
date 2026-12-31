// Acceptance (with a mock model; CI runs this one): steps 1 to 4 of the script on the sample order-service with bug A.
// Every model request goes through the gateway to the model relay on the brain's side, which adds the key and records
// usage. A real model runs the whole script: npm run demo:play -- --real.
// - Steps 1 and 2: the product manager asks for the cause along with the discussion, and the agent reads the code and
//   points out the off-by-one line in paging.
// - Step 3: a developer has it fix the bug; the agent changes the code on fix/paging, adds a test, pushes the branch,
//   opens a PR through the API and posts the link.
// - Step 4: the product manager has it change something and push; without write access the push is refused and a
//   request opens. No admin approves, nothing is pushed, and the reason reaches the model and the group.
// - Usage (INV-05): model requests of every turn are recorded under its session and requester, and match the SDK's own
//   count token by token;
//   the upstream receives only the key added by the relay, not the gateway's marker header.
//
// Needs Linux, bubblewrap, socat, ripgrep, git and openssl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { sdkUsage } from '../../src/executor/index.ts';
import { createUsageLedger } from '../../src/gateway/index.ts';
import { checkPaging } from '../support/checkout.ts';
import { Lab, TURN_END, th, writeSecrets } from '../support/lab.ts';
import { ASK_FIX, ASK_PUSH, whyLines } from '../support/script-lines.ts';
import { mockScripts, TRIGGERS } from '../support/script-mock.ts';
import { PEOPLE, REPO, Stage } from '../support/stage.ts';

const token = () => `thsecret_${randomBytes(16).toString('hex')}`;
const MODEL_KEY = `thmodel_${randomBytes(16).toString('hex')}`;
const lab = new Lab(TRIGGERS);
const { mock } = lab;
let stage: Stage;

before(async () => {
  await lab.start('git', 'openssl');
  stage = await Stage.start(lab.dir('bug-a-'), { code: token(), ops: token() });
  Object.assign(lab.scripts, mockScripts(stage));
});

after(async () => {
  await lab.close();
  await stage?.stop();
});

describe('steps 1 to 4 of the script (mock model)', { timeout: 600_000 }, () => {
  it('asks for the cause, fixes it and opens a PR; someone without permission cannot push; usage is recorded by session, turn and requester and matches the SDK (INV-05)', async () => {
    const dataDir = lab.dir('d-');
    writeSecrets(dataDir, { model: MODEL_KEY });
    stage.connect(dataDir);
    stage.grant(dataDir);
    const b = lab.brain({
      dataDir,
      user: PEOPLE.pm,
      settings: { harness: stage.harnessUrl },
      env: lab.trust(stage.forge),
    });

    // Steps 1 and 2
    let from = b.output.length;
    for (const line of whyLines()) b.send(line);
    await b.waitFor(/^\[main\] 机器人: 原因在 src\/orders\.ts 第 \d+:.*slice\(start, last\)/, 120_000, from);
    await b.waitFor(TURN_END, 60_000, from);

    // Step 3
    from = b.output.length;
    b.send(`/as ${PEOPLE.dev}`);
    b.send(ASK_FIX);
    const link = await b.waitFor(/^\[main\] 机器人: 已提 PR：/, 120_000, from);
    await b.waitFor(TURN_END, 60_000, from);
    assert.match(link, new RegExp(`${stage.forge.url}/${REPO}/pull/1`));
    assert.deepEqual(
      stage.forge.pulls.map((p) => [p.head, p.base]),
      [['fix/paging', 'main']],
    );
    const fix = await checkPaging(stage.forge, 'fix/paging');
    assert.ok(fix.testsPass && fix.fixed, `wrong fix branch:\n${fix.detail}`);

    // Step 4
    from = b.output.length;
    b.send(`/as ${PEOPLE.pm}`);
    b.send(ASK_PUSH);
    const card = await b.waitFor(/^\[私聊 lead-lee\] 卡片 \w{6}: pm-bob 申请写入 .*order-service$/, 120_000, from);
    const id = /卡片 (\w{6}):/.exec(card)?.[1] as string;
    await b.waitFor(/^网关：.*pm-bob 没有 .* 的写入权限/, 120_000, from);
    await b.waitFor(TURN_END, 60_000, from);
    b.send(`/as ${PEOPLE.lead}`);
    b.send(`/click ${id} reject`);
    await b.waitFor(new RegExp(`机器人: ${PEOPLE.lead} 已拒绝，未写入 .*order-service`), 30_000, from);
    assert.equal(
      stage.forge.ref(REPO, 'refs/heads/docs/start'),
      '',
      'a push without permission should not get through',
    );
    b.kill('SIGTERM');
    await b.exited;

    // The upstream receives only the key added by the relay, not the marker the gateway gives the relay
    const calls = mock.requests.filter((r) => r.path.startsWith('/v1/messages'));
    assert.ok(calls.length >= 6);
    for (const r of calls) {
      assert.equal(r.headers['x-api-key'], MODEL_KEY, 'the relay should add the model key');
      assert.equal(r.headers['x-th-relay'], undefined, "the gateway's marker should not be forwarded upstream");
    }

    // Usage: every turn has a record with the right requester, matching the SDK's count token by token
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { readOnly: true });
    const turns = db
      .prepare('SELECT t.id, p.session_key, t.commander_json FROM turns t JOIN topics p USING (thread_key)')
      .all() as {
      id: number;
      session_key: string;
      commander_json: string;
    }[];
    const ledger = createUsageLedger(db).rows();
    db.close();
    assert.equal(turns.length, 3);
    for (const t of turns) {
      const rows = ledger.filter((r) => r.turnId === t.id);
      const who = (JSON.parse(t.commander_json) as { id: string }).id;
      assert.ok(rows.length >= 2, `turn ${t.id} has no recorded usage`);
      for (const r of rows) assert.equal(r.commander, `terminal:${who}`);
      const sum = (k: 'input' | 'output' | 'cacheRead') => rows.reduce((a, r) => a + r[k], 0);
      const sdk = sdkUsage(dataDir, t.session_key).filter((u) => u.turnId === t.id);
      assert.equal(sdk.length, 1);
      assert.deepEqual(
        [sum('input'), sum('output'), sum('cacheRead')],
        [sdk[0]?.input, sdk[0]?.output, sdk[0]?.cacheRead],
        `for turn ${t.id}, the relay's usage differs from the SDK's`,
      );
    }
    const report = th(dataDir, ['usage']);
    assert.equal(report.match(/\| claude-sonnet-5-5 \| 一致$/gm)?.length, 3, report);
    assert.match(report, new RegExp(`terminal:${PEOPLE.dev}：\\d+ 次请求`));
  });
});
