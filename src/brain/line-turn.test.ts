// D-77: when the network line fails during a turn in direct mode, the card says so, and the failure is not put down to
// the login. The real agent and line are in the scenario test antigravity-login.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { TurnEvent } from '../contracts/index.ts';
import { AUTH_SAID } from '../executor/index.ts';
import { sayingWhy } from './line-turn.ts';

const DOWN = new Error('网络线路不通：ISP 没有响应');
const failed = {
  type: 'ended',
  sessionId: 's',
  outcome: 'error',
  error: 'Not logged in',
  said: AUTH_SAID.login,
} as const;

const collect = async (events: AsyncIterable<TurnEvent>, trouble: () => Error | undefined) => {
  const out: TurnEvent[] = [];
  for await (const e of sayingWhy(events, trouble, 5)) out.push(e);
  return out;
};

it('says that the line is down while the agent retries, keeps the steps, and takes it back when the line works again', async () => {
  let why: Error | undefined;
  const steps = [{ text: 'a', state: 'doing' as const }];
  const out = await collect(
    (async function* () {
      yield { type: 'progress', now: 'a', steps } as const;
      why = DOWN;
      await delay(60);
      why = undefined;
      await delay(60);
      yield { type: 'ended', sessionId: 's', outcome: 'ok' } as TurnEvent;
    })(),
    () => why,
  );
  assert.deepEqual(
    out.map((e) => (e.type === 'progress' ? [e.now, e.steps] : e.type)),
    [['a', steps], [`${DOWN.message}，正在重试`, steps], ['a', steps], 'ended'],
  );
});

it('a login that seems invalid while the line is down is the line; with the line working, or the quota used up, the reason stays', async () => {
  const end = async (e: TurnEvent, why?: Error) => {
    const [last] = await collect(
      (async function* () {
        yield e;
      })(),
      () => why,
    );
    return last?.type === 'ended' ? last.said : undefined;
  };
  assert.equal(await end(failed, DOWN), DOWN.message);
  assert.equal(await end(failed), AUTH_SAID.login);
  assert.equal(await end({ ...failed, spent: {} } as TurnEvent, DOWN), AUTH_SAID.login);
});
