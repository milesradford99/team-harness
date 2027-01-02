// Scheduled tasks on the requester's computer (D-134): what can be scheduled, and when a run was agreed to.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { type ComputerNames, computerOf, ScheduleComputers } from './schedule-computers.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import { adminMayResume, type Schedule, type ScheduleStore, whyNoRunFor } from './schedule-store.ts';
import type { Turn } from './store.ts';

const turn = {} as Turn;
const old = { id: 'c1', name: 'mac' };
const names = (use: 'moves' | 'reaches') =>
  ({
    use: () => use,
    offered: () => true,
    pick: (_: unknown, __: unknown, name: string) => ({ id: 'c2', name }),
  }) as unknown as ComputerNames;

it('keeps the computer it had unless another one or none is named', () => {
  const ask = (given: unknown, computer = undefined as typeof old | undefined) =>
    computerOf(names('moves'), turn, given, { writes: [], computer }, false);
  assert.equal(ask(undefined), undefined);
  assert.deepEqual(ask(undefined, old), old);
  assert.deepEqual(ask('win', old), { id: 'c2', name: 'win' });
  for (const none of ['none', '无']) assert.equal(ask(none, old), undefined);
});

it('cannot also write to repositories when the whole agent moves, nor be used in the team group', () => {
  const writes = [{ system: 'github', name: 'acme/docs' }];
  assert.throws(() => computerOf(names('moves'), turn, 'win', { writes }, false), /leave writes empty/);
  assert.ok(computerOf(names('reaches'), turn, 'win', { writes }, false));
  assert.throws(() => computerOf(names('moves'), turn, 'win', { writes: [] }, true), /moved to the team group/);
});

it('a run is agreed to only while the task still has the content and the computer it started with', () => {
  const agreed = (run: object, spec: object, job: unknown = {}) =>
    new ScheduleComputers(
      {} as ScheduleStore,
      { job: () => job, of: () => ({ run, spec }) } as unknown as ScheduleRuns,
    ).agreed(turn);
  const run = { rev: 2, computer: 'c1' };
  assert.equal(agreed(run, { rev: 2, computer: old }), true);
  assert.equal(agreed(run, { rev: 3, computer: old }), false);
  assert.equal(agreed(run, { rev: 2, computer: { id: 'c2', name: 'x' } }), false);
  assert.equal(agreed({ rev: 2 }, { rev: 2 }), false);
  assert.equal(agreed(run, { rev: 2, computer: old }, null), false, 'somebody spoke in the thread, or it was deleted');
});

it('an admin can neither run nor resume one on a computer, but can do so with any other', () => {
  const s = (computer?: typeof old) =>
    ({ state: 'paused', auto: true, owner: { name: '张三' }, spec: { computer } }) as unknown as Schedule;
  assert.equal(adminMayResume(s()), true);
  assert.equal(adminMayResume(s(old)), false);
  assert.equal(whyNoRunFor(s(), false), undefined);
  assert.match(whyNoRunFor(s(old), false) ?? '', /只有本人能运行或修改/);
});
