// Scheduled tasks on the task page (D-101): what a person has scheduled, when each runs next and which runs there have
// been. Clicks go to the same entry that handles cards.
// Clicking here never approves lasting write access, even for an admin (INV-20): an approval card is sent as usual, to
// be approved in the chat.
import type {
  AccessDesk,
  CardButton,
  CardFeedback,
  Identity,
  InboxDetail,
  InboxItem,
  InboxKind,
  InboxRun,
  ThreadRef,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Can } from './inbox-allowed.ts';
import { clip } from './inbox-kinds.ts';
import { cardOf, DRAFT_MS, pausedCard, planCard, planOf, refText, reportText, titleOf } from './schedule-cards.ts';
import { CONFIRM_IN_CHAT } from './schedule-computers.ts';
import type { Change } from './schedule-guide.ts';
import { scheduleBot, scheduleDest, scheduleGroup } from './schedule-place.ts';
import type { Run, Schedule, ScheduleStore, Spec } from './schedule-store.ts';
import { nextRuns, stampIn, triggerOf, whenText } from './schedule-time.ts';
import { runText } from './schedule-tools.ts';
import type { Schedules } from './schedules.ts';

export interface InboxSchedulesOptions {
  store: ScheduleStore;
  schedules: Schedules;
  desk: Pick<AccessDesk, 'sensitive' | 'jobs'>;
  group: (thread: ThreadRef) => string;
  placeOf: (thread: ThreadRef) => string;
  can: Can;
}

const MAX_LINE = 200;
const SHOWN_RUNS = 30;
const NAME = /^schedule:(\d+)$/;
const RUN = /^run:(\d+)$/;
const NONE = { lines: [], panels: [], words: [], answer: '', open: false };

const RESUME: CardButton = { label: tr`Resume`, value: 'resume', style: 'primary' };
const CONFIRM: CardButton = { label: tr`Confirm`, value: 'ok', style: 'primary' };
const REMOVE: CardButton = {
  ...{ label: tr`Delete`, value: 'delete', style: 'danger' },
  confirm: tr`This cannot be undone. The access granted to it is withdrawn as well. Past runs stay in the chat.`,
};
const CHANGES: Record<string, Change> = { pause: 'pause', skip: 'skip', run: 'run', delete: 'delete' };
const RUN_KIND: Record<Run['state'], InboxRun['kind']> = {
  ...{ running: 'busy', waiting: 'busy', done: 'ok', quiet: 'ok' },
  ...{ failed: 'bad', stopped: 'off', missed: 'off', skipped: 'off' },
};
const NEEDS = {
  have: tr`already granted`,
  ask: tr`needs approval from an admin`,
  unreadable: tr`cannot be read by the chat it was scheduled in right now`,
};
const STATES = ['draft', 'asking', 'active', 'paused', 'ended', 'deleted'];

const draftOf = (s: Schedule) => (s.draft && Date.now() - s.draft.at < DRAFT_MS ? s.draft : undefined);

const triggered = (s: Spec | undefined) => !!s && !!triggerOf(s.when);

function kindOf(s: Schedule): InboxKind {
  if (draftOf(s)) return 'confirm';
  if (s.state === 'asking') return 'colleague';
  if (s.state === 'active') return 'scheduled';
  return s.auto ? 'halted' : 'resting';
}

function buttonsOf(s: Schedule, kind: InboxKind, busy: boolean): CardButton[] {
  // One that waits for messages has nothing to work on until one comes.
  const waits = triggered(draftOf(s) ?? s.spec);
  const first = (label: string, value: string): CardButton[] => (waits ? [] : [{ label, value }]);
  if (kind === 'confirm') {
    const yes = [...first(tr`Confirm and run once first`, 'try'), CONFIRM];
    return [{ label: tr`Cancel`, value: 'no' }, ...(draftOf(s)?.computer ? [] : yes)];
  }
  if (kind === 'halted' || kind === 'resting') return [REMOVE, ...first(tr`Run once first`, 'resume-try'), RESUME];
  if (kind !== 'scheduled') return [REMOVE];
  return [
    REMOVE,
    { label: tr`Pause`, value: 'pause' },
    ...(s.skip || !s.nextAt ? [] : [{ label: tr`Skip the next run`, value: 'skip' }]),
    ...(busy || s.runFirst || waits ? [] : [{ label: tr`Run now`, value: 'run' }]),
  ];
}

/**
 * Which state is being looked at. When running as usual, only changes to the content count: otherwise clicking "Pause"
 * just after a run finished would have no effect.
 */
const basisOf = (s: Schedule, last: Run | undefined) => {
  const version = (s.draft?.version ?? s.spec?.version ?? 0) * STATES.length + STATES.indexOf(s.state);
  return (s.state === 'paused' ? (last?.id ?? 0) : 0) * 100_000 + version;
};

export class InboxSchedules {
  readonly #o: InboxSchedulesOptions;

  constructor(o: InboxSchedulesOptions) {
    this.#o = o;
  }

  /** Which scheduled task's run a conversation of the session layer is. */
  of(threadKey: string): Schedule | undefined {
    const id = RUN.exec((JSON.parse(threadKey) as string[])[2] ?? '')?.[1];
    const run = id ? this.#o.store.run(Number(id)) : undefined;
    return run && this.#o.store.get(run.scheduleId);
  }

  /** The card for an automatic pause says the same as the item, so it is not listed twice. */
  covers = (card: string) => cardOf(card)?.kind === 'schedule';

  /** undefined for one they cannot see. Those that finished or were just canceled are not listed. */
  list(who: Identity): Promise<(InboxItem | undefined)[]> {
    const mine = this.#o.store
      .of(`${who.channel}:${who.id}`)
      .filter((s) => draftOf(s) || (s.spec && s.state !== 'ended' && s.state !== 'draft'));
    return Promise.all(mine.map((s) => this.#item(who, s)));
  }

  mine(who: Identity, id: string): Schedule | undefined {
    const n = NAME.exec(id)?.[1];
    const s = n ? this.#o.store.get(Number(n)) : undefined;
    return s && s.state !== 'deleted' && s.owner.channel === who.channel && s.owner.id === who.id ? s : undefined;
  }

  /** asked: whether this request of theirs can still be opened. */
  async open(who: Identity, s: Schedule, asked: (replyId: number) => boolean): Promise<InboxDetail | undefined> {
    const item = await this.#item(who, s);
    if (!item || item.guarded) return item && { ...item, ...NONE };
    const zone = (s.spec ?? s.draft)?.when.zone ?? '';
    const runs = this.#o.store.runs(s.id, SHOWN_RUNS).map((r): InboxRun => {
      const to = r.turnId !== undefined && asked(r.turnId) ? `reply:${r.turnId}` : undefined;
      const late = r.turnId !== undefined && r.startedAt - r.plannedAt > 10 * 60_000;
      const back = r.fallback ? tr` (team group unavailable, posted to the original chat)` : '';
      const line = `${r.note || runText({ ...r, note: '' })}${late ? tr` (made up at ${stampIn(zone, r.startedAt)})` : ''}${back}`;
      return { kind: RUN_KIND[r.state], line, at: r.plannedAt, ...(to ? { id: to } : {}) };
    });
    return { ...item, ...NONE, lines: this.#lines(s), runs };
  }

  #lines(s: Schedule): string[] {
    const { schedules, desk, placeOf } = this.#o;
    const draft = draftOf(s);
    if (draft) {
      const needs = schedules.needs(s, draft);
      const caution = desk.jobs.caution(scheduleBot(s));
      return planOf({ schedule: s, needs, admin: false, approver: tr`an admin`, caution }).lines;
    }
    const spec = s.spec as Spec;
    const next = s.nextAt ? nextRuns(spec.when, s.nextAt - 1, 3).map((t) => stampIn(spec.when.zone, t)) : [];
    const writes = schedules.needs(s, spec).map((n) => tr`Write access to ${refText(n.ref)}: ${NEEDS[n.state]}`);
    return [
      ...(s.why ? [tr`Paused because: ${s.why}`] : []),
      tr`Time: ${whenText(spec.when)}`,
      ...(next.length ? [tr`Next: ${next.join(tr`, `)}${s.skip ? tr`; the first of these will be skipped` : ''}`] : []),
      tr`To do: ${spec.what}`,
      tr`Results: ${reportText(spec.quiet)}`,
      ...(spec.computer ? [tr`Computer: ${spec.computer.name}`] : []),
      ...(s.model ? [tr`Model: ${s.model.name}, chosen by an admin`] : []),
      tr`Runs in: ${placeOf(scheduleDest(s))}, in a new thread each time`,
      tr`Access: ${writes.join('\n') || (triggered(spec) ? tr`read-only` : tr`does not write to any repository`)}`,
    ];
  }

  async #item(who: Identity, s: Schedule): Promise<InboxItem | undefined> {
    const { store, desk, group, placeOf, can } = this.#o;
    const dest = scheduleDest(s);
    if (!(await can(who, dest))) return undefined;
    const spec = (draftOf(s) ?? s.spec) as Spec;
    const [last] = store.runs(s.id, 1);
    const kind = kindOf(s);
    const guarded = desk.sensitive(scheduleGroup(s, group));
    return {
      ...{ id: `schedule:${s.id}`, kind, title: titleOf(s), basis: basisOf(s, last), place: placeOf(dest) },
      line: guarded ? tr`View this in the chat.` : clip(this.#line(s, kind, last), MAX_LINE),
      at: s.draft?.at ?? last?.endedAt ?? last?.startedAt ?? s.createdAt,
      often: whenText(spec.when),
      buttons: guarded ? [] : buttonsOf(s, kind, !!store.current(s.id)),
      ...(s.nextAt && kind === 'scheduled' ? { next: s.nextAt } : {}),
      ...(guarded ? { guarded } : {}),
    };
  }

  #line(s: Schedule, kind: InboxKind, last: Run | undefined): string {
    if (kind === 'confirm' && draftOf(s)?.computer) return CONFIRM_IN_CHAT;
    if (kind === 'confirm')
      return s.spec
        ? tr`A change is waiting for you to confirm; until then it runs as before`
        : tr`Check the time and what to do; it starts running once confirmed`;
    if (kind === 'colleague') return tr`Waiting for an admin to approve write access`;
    if (s.why) return s.why;
    if (s.runFirst) return tr`About to run`;
    if (s.skip) return tr`The next run will be skipped`;
    return last ? tr`Last run: ${last.note || runText(last)}` : tr`Has not run yet`;
  }

  /** Clicked outside the chat. Whether they can see it and whether the button is there was checked by the caller. */
  press(who: Identity, s: Schedule, button: string): CardFeedback {
    const { schedules } = this.#o;
    const change = CHANGES[button];
    if (change) return schedules.change(s, change, who);
    // Uses the same basis as the buttons: in the seconds after a draft expired and before it is removed, the button is
    // already Resume.
    const draft = draftOf(s);
    const card = draft ? planCard(s.id, draft.version) : pausedCard(s.id);
    const { ok, text } = schedules.press({ card, button, by: who }, 'page') ?? {
      ok: false,
      text: tr`This action does not exist`,
    };
    return { ok, text };
  }
}
