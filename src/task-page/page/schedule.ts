// Scheduled tasks (D-101): the page "Recurring" on phones, and the details of one. The list for three columns is in
// wide.ts.
import type { InboxItem, InboxRun } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import type { Detail } from '../protocol.ts';
import { now } from './api.ts';
import { icon } from './icons.ts';
import { isSchedule, items, KINDS } from './state.ts';
import { esc, when } from './text.ts';

/** Shown on the right: when the next run is, if it runs as usual. */
export const nextOf = (i: InboxItem) => (i.next ? when(i.next, now()) : '');

export const schedules = () => items().filter(isSchedule);
export const NO_SCHEDULE = tr`No scheduled tasks yet. To arrange one, say the time in a new task, for example "summarize yesterday's commits every day at 9"; it starts once you have checked and confirmed it.`;

const SIGN: Record<InboxRun['kind'], [color: string, sign: string]> = {
  ok: ['green', icon('ok')],
  bad: ['red', icon('warn')],
  busy: ['blue', '<span class="spin"></span>'],
  off: ['gray', icon('next')],
};

function run({ id, kind, line, at }: InboxRun): string {
  const [color, sign] = SIGN[kind];
  const inside = `<span class="tile s ${color}">${sign}</span><span class="grow">${esc(line)}</span><time>${when(at, now())}</time>`;
  return id ? `<button data-run="${id}">${inside}</button>` : `<div>${inside}</div>`;
}

/** The runs, below the notes in the details. */
export function runsPart(d: Detail): string {
  if (!d.runs?.length) return '';
  return `<div><h3>${tr`Runs`}</h3><div class="runs">${d.runs.map(run).join('')}</div></div>`;
}

/** The status at the very top of the details. */
export const pillOf = (i: InboxItem) => (i.kind === 'colleague' ? tr`Needs an approval` : KINDS[i.kind][0]);
