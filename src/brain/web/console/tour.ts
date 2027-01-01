// The tutorial (D-115): after the installation, uses each main feature once in the recommended order. This is the page
// and the progress; the steps are in tour-steps.ts.
// It is opened from a card on the overview, which is gone once it is closed or completed; it can be started again under
// the general settings.

import { tr } from '../../../lang/index.ts';
import type { PastTurn } from '../../../session/index.ts';
import { type Act, mark, marks, type Part, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { turnsOf } from '../data.ts';
import { TOUR } from '../guide.ts';
import { type Html, html, trHtml } from '../html.ts';
import { usesSmall } from '../local-step.ts';
import { tell } from '../start-step.ts';
import { alert, poll, press, row, rows, waiting } from '../ui.ts';
import { block, card, pad, toTurn } from './parts.ts';
import { beginNow, link, STEPS, type Step } from './tour-steps.ts';

const skipKey = (id: string) => `tour-skip:${id}`;
type State = 'done' | 'skip' | 'todo';
interface Progress {
  steps: { step: Step; state: State }[];
  next: Step | undefined;
  done: number;
}
function progress(w: Web, turns: PastTurn[]): Progress {
  const m = marks(w);
  const steps = STEPS.map((step) => ({
    step,
    state: (step.done(w, turns) ? 'done' : m.has(skipKey(step.id)) ? 'skip' : 'todo') as State,
  }));
  return {
    steps,
    next: steps.find((s) => s.state === 'todo')?.step,
    done: steps.filter((s) => s.state === 'done').length,
  };
}

function stateOf(w: Web, p: () => Progress): string | undefined {
  const state = marks(w).get(TOUR);
  if (state !== 'on' || p().next) return state;
  // Recorded once done, so it does not come back if the code platform is disabled later.
  mark(w, TOUR, 'done');
  return 'done';
}
export function beginTour(w: Web) {
  if (settingsOf(w)?.channel !== 'feishu') return;
  beginNow(w);
  mark(w, FROM, undefined);
  for (const { id } of STEPS) mark(w, skipKey(id), undefined);
  mark(w, TOUR, 'on');
}

/** Up to which turn there were when this step was opened: earlier results do not count for it. */
const FROM = 'tour-from';
function startedAt(w: Web, step: Step, turns: PastTurn[]): number {
  const [id, from] = (marks(w).get(FROM) ?? '').split(' ');
  if (id === step.id) return Number(from);
  const newest = turns[0]?.id ?? 0;
  mark(w, FROM, `${step.id} ${newest}`);
  return newest;
}

/**
 * What became of the sentence just sent: if it failed, says why; if it finished but does not count for this step, says
 * so too, instead of leaving people waiting.
 */
function lately(w: Web, step: Step, turns: PastTurn[]): Html {
  const from = startedAt(w, step, turns);
  const waits = step.waits?.(w, turns);
  if (waits) return waiting(waits);
  const t = turns.find((x) => x.id > from && !['asked', 'ended', 'schedule'].includes(x.origin));
  if (!t) return waiting(tr`Waiting for it to be done; this page updates automatically`);
  const problem = tell(t);
  const look = html`<a class="btn quiet mini" href="${toTurn(t)}">${tr`View the task`}</a>`;
  if (problem) return html`${rows([problem])}<div class="end">${look}</div>`;
  if (t.status !== 'done') return waiting(tr`Received, working on it`);
  const note = tr`This may take a moment. If the next step does not open by itself, try again in other words or skip this step.`;
  return rows([
    row({ lamp: 'warn', title: tr`The task has ended, but this step is not completed`, note, action: look }),
  ]);
}

function current(w: Web, step: Step, turns: PastTurn[]): Html {
  const weak =
    step.hard &&
    usesSmall(w) &&
    html`${alert('warn', tr`Small local models often cannot complete this step. Change the model first, or skip it.`)}`;
  const later = press('tour-skip', tr`Skip this step`, { kind: 'text mini', with: { id: step.id } });
  return card(
    step.name,
    pad(
      html`<div class="tour"><p>${step.why}</p>${weak}${step.body(w)}${lately(w, step, turns)}<div class="aside">${later}</div></div>`,
    ),
  );
}

/** All steps; click a name to do a later one first. */
function list({ steps }: Progress, now: Step | undefined): Html {
  const line = ({ step, state }: Progress['steps'][number]) => {
    if (state === 'done') return row({ lamp: 'ok', title: step.name });
    if (step === now)
      return row({ lamp: 'wait', title: html`<b>${step.name}</b>`, note: tr`This is the current step` });
    const title = html`<a href="tour?step=${step.id}">${step.name}</a>`;
    return row({ lamp: 'wait', title, note: state === 'skip' ? tr`Skipped` : '' });
  };
  return block(rows(steps.map(line)));
}

const DONE = html`<p>${tr`You know the main features now. These can be set up when you need them:`}</p>`;
const MORE = [
  row({
    title: tr`Connect external tools`,
    note: tr`Documents, databases, monitoring and internal systems`,
    action: html`<a class="btn quiet mini" href="connections">${tr`View`}</a>`,
  }),
  row({
    title: tr`Set the access of members`,
    note: tr`Admins, and the repositories each member can change`,
    action: html`<a class="btn quiet mini" href="people">${tr`View`}</a>`,
  }),
  row({
    title: tr`Enable the member task page`,
    note: tr`Handle your tasks in one place on a computer or phone, only on the internal network`,
    action: html`<a class="btn quiet mini" href="task-page">${tr`View`}</a>`,
  }),
];

const again = (text: string) => html`<div class="end">${press('tour-start', text)}</div>`;
/** Completed, closed or never started. */
function closed(state: string | undefined): Html {
  if (state === 'done') return card(tr`The tutorial is completed`, pad(DONE, rows(MORE), again(tr`Start over`)));
  const what = html`<p>${trHtml`${STEPS.length} steps: ${STEPS.map((s) => s.name).join(tr`, `)}.`}</p>`;
  return card(tr`Try the main features`, pad(what, again(state ? tr`Start over` : tr`Start`)));
}

/** If the address names a step that is not done, stays there; otherwise the next one. */
const picked = (p: Progress, id: string | null) =>
  (p.steps.find((s) => s.step.id === id && s.state !== 'done')?.step ?? p.next) as Step;

export const tourPart: Part = (w, { q }) => {
  const turns = turnsOf(w, {});
  const p = progress(w, turns);
  const id = q.get('now');
  // If it was completed while on this page, says so and moves on.
  const was = p.steps.find((s) => s.step.id === id && s.state === 'done');
  if (was) return { go: 'tour', good: tr`Completed: ${was.step.name}.` };
  if (stateOf(w, () => p) !== 'on') return { go: 'tour' };
  const now = picked(p, id);
  return html`<div class="cols split">${current(w, now, turns)}${list(p, now)}</div>`;
};

export const tourPage: View = async (w, v): Promise<Screen> => {
  const lead = tr`Try the main features in the recommended order; the next step opens automatically.`;
  const at = { title: tr`Tutorial`, at: 'tour', up: ['./', tr`Overview`] as [string, string], lead };
  if (settingsOf(w)?.channel !== 'feishu') {
    const why = html`<p>${tr`The tutorial takes place in Feishu.`}</p>${link('guide/feishu', tr`Connect Feishu`)}`;
    return { ...at, body: card(tr`Feishu is not connected yet`, pad(why)) };
  }
  const state = stateOf(w, () => progress(w, turnsOf(w, {})));
  if (state !== 'on') return { ...at, body: closed(state) };
  const p = progress(w, turnsOf(w, {}));
  const now = picked(p, v.q.get('step'));
  const page = await tourPart(w, { ...v, q: new URLSearchParams({ now: now.id }) });
  return {
    ...at,
    body: poll(`tour?now=${now.id}`, page as Html),
    actions: press('tour-end', tr`Close the tutorial`, { kind: 'quiet' }),
  };
};

/** A card at the top of the overview; gone once it is closed or completed. */
export function tourCard(w: Web): Html | false {
  // Closed or completed is the usual case, and needs none of the history.
  if (marks(w).get(TOUR) !== 'on') return false;
  const p = progress(w, turnsOf(w, {}));
  if (stateOf(w, () => p) !== 'on' || !p.next) return false;
  const go = trHtml`<a class="btn mini" href="tour">Continue</a>${press('tour-end', tr`Close`, { kind: 'quiet mini' })}`;
  const note = html`${p.next.why}<div class="acts">${go}</div>`;
  return card(
    tr`Tutorial`,
    rows([row({ title: tr`Next step: ${p.next.name}`, note })]),
    html`<span class="soft">${trHtml`${p.done} / ${STEPS.length} completed`}</span>`,
  );
}

/** A row in the general settings: start again from here after closing or completing it. */
export function tourRow(w: Web): Html | undefined {
  if (settingsOf(w)?.channel !== 'feishu') return undefined;
  const state = stateOf(w, () => progress(w, turnsOf(w, {})));
  const action =
    state === 'on'
      ? html`<a class="btn quiet mini" href="tour">${tr`Continue`}</a>`
      : press('tour-start', state ? tr`Start over` : tr`Start`, { kind: 'quiet mini' });
  return row({ title: html`<b>${tr`Tutorial`}</b>`, note: tr`Try the main features step by step in Feishu.`, action });
}

export const tourActs: Record<string, Act> = {
  'tour-start': (w) => {
    beginTour(w);
    return { go: 'tour' };
  },
  'tour-skip': (w, f) => {
    if (STEPS.some((s) => s.id === f.get('id'))) mark(w, skipKey(f.get('id')), '1');
    return { go: 'tour' };
  },
  'tour-end': (w) => {
    mark(w, TOUR, 'closed');
    return { go: './', good: tr`The tutorial was closed. You can start it again under "General settings".` };
  },
};
