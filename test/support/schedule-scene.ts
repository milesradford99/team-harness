// Shared setup for tests of scheduled tasks: draft one, make it due, see how many times it ran.
import assert from 'node:assert/strict';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { type Schedule, ScheduleStore } from '../../src/session/index.ts';
import { type Driver, type drivers, type feishuDriver, REPO, setup, until } from './channel-drivers.ts';

type Make = (typeof drivers)[number][1];

const NAME = '每日汇总';
export const WRITES = `${REPO.system}/${REPO.name}`;
export const DAILY = { title: NAME, what: '汇总昨天合并的 PR', cron: '0 9 * * *' };
export const HOUR = 3600_000;
export const use = async (req: TurnRequest, name: string, input: Record<string, string | number>) => {
  const tool = req.tools?.find((t) => t.name === name);
  assert.ok(tool, `this turn has the tool ${name}`);
  return tool.call(input);
};
export const said = (d: Driver, place: string) => d.brainTexts(place).join('\n');
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type FeishuDriver = Awaited<ReturnType<typeof feishuDriver>>;
type Kit = Awaited<ReturnType<typeof setup>>;
type Reply = string | Question[];
export type Play = (r: TurnRequest) => Reply | Promise<Reply>;

export interface Scene extends Kit {
  store: ScheduleStore;
  /** Has the front desk draft one in the main chat of place. */
  draft(place: string, user: string, input: Record<string, string | number>): Promise<string>;
  /** The turns of scheduled runs. */
  runs(): TurnRequest[];
  only(): Schedule;
  /** Everything the terminal printed. */
  printed(): string;
  /** Pretends it was due ago milliseconds ago and waits until it is handled. */
  due(ago?: number): Promise<void>;
}

/**
 * Setup on one channel: a real session layer and permission tables, with a model that answers scheduled runs from
 * plays.
 */
export const sceneOn =
  (make: Make) =>
  async (plays: Play[], f: (t: Scene) => Promise<void>, o: Parameters<typeof setup>[1] = {}) => {
    const t = await setup(make, o);
    let front: Play | undefined;
    t.executor.play = async (r) => {
      if (r.prompt.includes('This is an automatic run')) return (await plays.shift()?.(r)) ?? '照常。';
      const now = front;
      front = undefined;
      return now?.(r) ?? '好。';
    };
    const store = new ScheduleStore(t.db);
    const only = () => store.all().at(-1) as Schedule;
    await t.sessions.recover();
    try {
      await f({
        ...{ ...t, store, only, printed: () => t.d.printed?.() ?? '' },
        runs: () => t.executor.turns.filter((r) => r.prompt.includes('This is an automatic run')),
        async draft(place, user, input) {
          let result = '';
          front = async (r) => {
            result = await use(r, 'schedule_task', input).catch((e: Error) => `错误：${e.message}`);
            return '已起草，请核对卡片。';
          };
          await t.d.say(place, user, '以后每天汇总一下', true);
          await until('drafted', () => !!result);
          await t.sessions.idle();
          return result;
        },
        async due(ago = 1000) {
          const at = Date.now() - ago;
          store.set(only().id, { nextAt: at });
          await until('handled this run', () => (only().nextAt ?? Number.POSITIVE_INFINITY) > Date.now());
          await t.sessions.idle();
        },
      });
    } finally {
      t.sessions.stop();
      await t.sessions.idle();
      t.d.close();
    }
  };
