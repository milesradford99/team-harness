// Which steps the setup wizard has and how far each of them is. The page of each step is in its own *-step.ts.

import { createSystems } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { checkBasics } from '../doctor.ts';
import { grantsOf, hasSandboxed, mark, marks, settingsOf, type Web } from './context.ts';
import { turnsOf } from './data.ts';

/**
 * Only what it cannot work without. The code platform and the Harness repository can be connected in the admin console
 * at any time after the installation (D-113).
 */
export type StepId = 'machine' | 'model' | 'feishu' | 'start';
export interface Step {
  id: StepId;
  name: string;
  state: 'done' | 'skip' | 'todo';
}

const NAMES: Record<StepId, string> = {
  machine: tr`Runtime environment`,
  model: tr`Model`,
  feishu: tr`Feishu`,
  start: tr`Start using it`,
};

/** Checking the machine starts several programs; once it passed it is not checked again. */
const fine = new Set<string>();

/** Whether this machine can use a mode; the current mode if not given. */
export function machineFine(w: Web, sandboxed = hasSandboxed(w)): boolean {
  const { dataDir } = w.state;
  const key = `${dataDir} ${sandboxed}`;
  if (!fine.has(key) && !checkBasics(dataDir, sandboxed).some((c) => c.level === 'fail')) fine.add(key);
  return fine.has(key);
}

export function stepsOf(w: Web): Step[] {
  const settings = settingsOf(w);
  const m = marks(w);
  const done: Record<StepId, boolean> = {
    machine: machineFine(w),
    model: m.has('model-ok'),
    feishu:
      settings?.channel === 'feishu' &&
      w.state.secrets.get('feishu') !== undefined &&
      grantsOf(w)
        .admins()
        .some((a) => a.startsWith('feishu:')),
    start: m.has('finished'),
  };
  const ids = Object.keys(NAMES) as StepId[];
  return ids.map((id) => ({ id, name: NAMES[id], state: done[id] ? 'done' : m.has(`skip:${id}`) ? 'skip' : 'todo' }));
}

/** The first one that is not done yet; undefined if all are. */
export const todo = (w: Web): StepId | undefined => stepsOf(w).find((s) => s.state === 'todo')?.id;

/**
 * The mark of the tutorial (D-115): on is in progress, done is completed, closed is closed by them, and missing means
 * it was never started.
 */
export const TOUR = 'tour';

/**
 * Where to go after this step: the first later one that is not done, or the admin console. For what is not a step of
 * the wizard (code platform, Harness repository) it looks at the whole wizard; during the tutorial it goes back to the
 * tutorial.
 */
export function after(w: Web, id: StepId | 'code' | 'harness'): string {
  const steps = stepsOf(w);
  const rest = steps.slice(steps.findIndex((s) => s.id === id) + 1);
  const to = rest.find((s) => s.state === 'todo');
  if (to) return `guide/${to.id}`;
  return ['code', 'harness'].includes(id) && marks(w).get(TOUR) === 'on' ? 'tour' : './';
}

/** What it works without but is more useful with, and is not set up yet. */
export function extras(w: Web): { id: 'code' | 'harness'; name: string; without: string }[] {
  const code = createSystems(w.state.db)
    .list()
    .some((s) => s.git);
  return [
    ...(code
      ? []
      : [{ id: 'code' as const, name: tr`Code platform`, without: tr`Agents cannot see the team's repositories yet` }]),
    ...(settingsOf(w)?.harness
      ? []
      : [
          {
            id: 'harness' as const,
            name: tr`the Harness repository`,
            without: tr`Team rules and notes are not available`,
          },
        ]),
  ];
}

/**
 * Installed and used before there were web pages: goes straight to the admin console instead of through the wizard
 * again.
 */
export function adoptOld(w: Web) {
  const worked = marks(w).size ? undefined : turnsOf(w, { status: ['done'], limit: 1 })[0];
  if (!worked) return;
  // The model last worked at the time of that task; later failures still count, and the overview has to mention them.
  mark(w, 'model-ok', String(Date.parse(worked.createdAt)));
  mark(w, 'finished', String(Date.now()));
}

export const skip = (w: Web, id: StepId) => mark(w, `skip:${id}`, '1');
