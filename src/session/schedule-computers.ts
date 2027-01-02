// Scheduled tasks that work on the requester's own computer (D-134): which one, who may do what with such a task, and
// whether a run was agreed to in advance.

import type { ToolField } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { MyComputers } from './my-computers.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import type { ScheduleStore, Spec } from './schedule-store.ts';
import { triggerOf } from './schedule-time.ts';
import type { Turn } from './store.ts';

export type ComputerNames = Pick<MyComputers, 'offered' | 'pick' | 'use'>;

/** Only where the requester's computer can be used (D-134). */
export const ON_COMPUTER: ToolField = {
  type: 'string',
  description:
    'The name of the requester\'s own computer, if the work has to be done on it. Use it only when they asked for that. If it is not connected at the planned time, the run waits for it for a while. When changing a task, "none" means it no longer uses one',
  optional: true,
};

/** The task page is easier to get into than the chat account, and confirming hands over their computer. */
export const CONFIRM_IN_CHAT = tr`It works on your computer, so confirm it on the card in the chat.`;

/** Which computer it is to work on, by the name that was given. */
export function computerOf(
  computers: ComputerNames,
  turn: Turn,
  given: unknown,
  want: Pick<Spec, 'writes' | 'computer' | 'when'>,
  moved: boolean,
): Spec['computer'] {
  const name = typeof given === 'string' ? given.trim() : '';
  const old = name ? undefined : want.computer;
  const c = name && !/^(none|无)$/i.test(name) ? computers.pick(turn, turn.commander, name, true) : old;
  if (!c) return undefined;
  if (triggerOf(want.when))
    throw new Error(
      'A task that runs for messages cannot use a computer, because others write the messages and nobody checks them first. Give computer "none" to go on without it, and tell the user.',
    );
  if (moved)
    throw new Error(
      'It was moved to the team group, where a computer cannot be used. Ask an admin to move it back first, or schedule a new one.',
    );
  if (want.writes.length && computers.use(turn) === 'moves')
    throw new Error(
      'A task on the computer has no access to repositories or connected systems, so leave writes empty or leave out the computer.',
    );
  return { id: c.id, name: c.name };
}

export class ScheduleComputers {
  readonly #store: ScheduleStore;
  readonly #runs: Pick<ScheduleRuns, 'of' | 'job'>;

  constructor(store: ScheduleStore, runs: Pick<ScheduleRuns, 'of' | 'job'>) {
    [this.#store, this.#runs] = [store, runs];
  }

  /** On which computer this thread works, if it is a run that does. */
  computer(threadKey: string): string | undefined {
    const id = /^run:(\d+)$/.exec((JSON.parse(threadKey) as string[])[2] ?? '')?.[1];
    return id ? this.#store.run(Number(id))?.computer : undefined;
  }

  /**
   * Whether the owner confirmed exactly this, including the computer. Not once somebody speaks in the thread, or if it
   * was changed or deleted since the run started.
   */
  agreed(turn: Turn): boolean {
    const f = this.#runs.job(turn) && this.#runs.of(turn);
    return !!f?.run.computer && f.run.rev === f.spec.rev && f.run.computer === f.spec.computer?.id;
  }
}
