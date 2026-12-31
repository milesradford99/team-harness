// D-81: when a sign-in or key stops working, try once more first, tell admins only if that fails too, say it once, and
// say once when it is back. Reaching an admin is in the scenario test alarms.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Executor, TurnRequest } from '../contracts/index.ts';
import { AUTH_SAID } from '../executor/index.ts';
import type { Alarm } from './line.ts';
import { watchLogin } from './login-watch.ts';

it('a passing sign-in failure is retried without bothering admins; they are told once if the retry fails too; a dead line does not count; one success means it is back', async () => {
  const told: Alarm[] = [];
  let up = true;
  const inner = {
    runTurn: async function* () {
      yield { type: 'ended', outcome: 'ok' };
    },
  } as unknown as Executor;
  const { executor, outages } = watchLogin(inner, { tell: (a) => told.push(a), whose: () => '甲：', up: () => up });
  const work = async () => {
    for await (const _ of executor.runTurn({} as TurnRequest));
  };
  assert.equal(outages.kindOf(AUTH_SAID.key, 0), 'login', 'the first time, retry by itself');
  up = false;
  assert.equal(outages.kindOf(AUTH_SAID.key, 1), 'login', 'the line is down, which proves nothing');
  up = true;
  await work();
  assert.equal(told.length, 0, 'a retry fixed it, so admins need not know');

  assert.equal(outages.kindOf(AUTH_SAID.key, 1), undefined, 'the retry failed too, so no more retries');
  assert.equal(told.length, 1);
  assert.equal(
    outages.kindOf(AUTH_SAID.key, 0),
    undefined,
    'already known to be invalid, so other tasks do not retry either',
  );
  assert.deepEqual(
    told.map((a) => a.title),
    ['甲：模型服务认证失败，任务无法执行'],
  );
  await work();
  await work();
  assert.deepEqual(
    told.slice(1).map((a) => a.title),
    ['甲：模型服务已恢复'],
  );
  assert.equal(outages.kindOf(AUTH_SAID.key, 0), 'login', 'a later failure starts over');
  assert.equal(outages.kindOf('任务执行失败', 0), undefined, 'other errors are not its business');
});
