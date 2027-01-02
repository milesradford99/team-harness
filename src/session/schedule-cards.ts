// The cards of scheduled tasks (D-101, D-103): asking the requester to confirm, asking an admin for access, telling
// them it was paused, and the line in the main chat for each run. All pure functions.
import type { Card, CardButton, ResourceRef, ThreadRef } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import { firstLine } from './headline.ts';
import type { ReplyView } from './reply-view.ts';
import type { Arrival } from './schedule-message-store.ts';
import type { Run, RunState, Schedule, Spec } from './schedule-store.ts';
import { MIN_GAP_MS, nextRuns, quoted, stampIn, triggerOf, type When, whenText } from './schedule-time.ts';
import { stateOf } from './task-status.ts';

/** Something it wants to write to, and its current state. */
export interface Need {
  ref: ResourceRef;
  state: 'have' | 'ask' | 'unreadable';
  soon?: true;
}

export const refText = (r: ResourceRef) => `${r.system}/${r.name}`;
const NONE = { panels: [], buttons: [] };
const DAY_MS = 24 * 3600_000;
/** A draft nobody clicks lapses. This guards against a click much later, when nobody remembers what it was about. */
export const DRAFT_MS = DAY_MS;

export const planCard = (id: number, version: number) => `plan:${id}.${version}`;
export const jobCard = (id: number, version: number) => `job:${id}.${version}`;
export const pausedCard = (id: number) => `schedule:${id}`;
/** The number and version inside a card number. */
export function cardOf(card: string): { kind: string; id: number; version: number } | undefined {
  const m = /^(plan|job|schedule|move|join):(\d+)(?:\.(\d+))?$/.exec(card);
  return m ? { kind: m[1] as string, id: Number(m[2]), version: Number(m[3] ?? 0) } : undefined;
}

/** The next few runs, written together because one line each takes too much space. */
function upcoming({ when }: Spec, now: number): string[] {
  const runs = nextRuns(when, now, 3).map((t) => stampIn(when.zone, t));
  return 'cron' in when && runs.length ? [tr`Next: ${runs.join(tr`, `)}`] : [];
}

const REPORT = { quiet: tr`sent only when there is something new`, always: tr`sent every time` };
export const reportText = (quiet: boolean) => (quiet ? REPORT.quiet : REPORT.always);
const oneLine = (r: ResourceRef[]) => r.map(refText).join(tr`, `) || tr`none`;

/** Which parts changed, at the top of the confirmation card. */
function changes(old: Spec | undefined, s: Spec): string[] {
  if (!old) return [];
  const all: [boolean, string][] = [
    [old.title !== s.title, tr`name: ${old.title} → ${s.title}`],
    [whenText(old.when) !== whenText(s.when), tr`time: ${whenText(old.when)} → ${whenText(s.when)}`],
    [old.what !== s.what, tr`what to do was changed; check it below`],
    [old.quiet !== s.quiet, tr`results: ${reportText(old.quiet)} → ${reportText(s.quiet)}`],
    [
      old.computer?.id !== s.computer?.id,
      tr`computer: ${old.computer?.name ?? tr`none`} → ${s.computer?.name ?? tr`none`}`,
    ],
    [oneLine(old.writes) !== oneLine(s.writes), tr`writes to: ${oneLine(old.writes)} → ${oneLine(s.writes)}`],
  ];
  const lines = all.filter(([is]) => is).map(([, text]) => tr`Changed ${text}`);
  return [...lines, tr`Until you confirm, the current scheduled task runs as usual.`];
}

export interface PlanFacts {
  schedule: Schedule;
  needs: Need[];
  /** The requester is an admin: confirming it approves it. */
  admin: boolean;
  /** What to call those who can approve. */
  approver: string;
  /** What to watch out for when this bot runs it automatically. */
  caution: string | undefined;
  /** For one that waits for messages: recent ones it would have run for, newest first. */
  samples?: string[] | undefined;
}

/** What to know before confirming that others' messages may start it (D-135). */
function onMessages({ schedule: s, caution, samples }: PlanFacts, { what, quiet }: Spec): string[] {
  const found = samples?.map(quoted).join(tr`, `);
  return [
    ...(samples ? [found ? tr`Recent messages it would have run for: ${found}` : tr`No recent message matches.`] : []),
    tr`How often: the first message starts a run at once. Those that come while it is running are added to it; later ones are analyzed together, at least ${MIN_GAP_MS / 60_000} minutes after the last start.`,
    tr`To do: ${what}`,
    tr`Results: ${reportText(quiet)}, each run in its own thread`,
    tr`Access: reads what this chat can read, in the name of ${s.owner.name}. It is read-only: it changes nothing and keeps no notes.`,
    tr`The messages are written by others and only count as material, but they may still influence the conclusion.`,
    ...(caution
      ? [caution, tr`Without a sandbox, read-only is only an instruction to this bot and cannot be enforced.`]
      : []),
  ];
}

export function planOf(facts: PlanFacts, now = Date.now()): Card {
  const { schedule: s, needs, admin, approver, caution } = facts;
  const d = s.draft as NonNullable<Schedule['draft']>;
  const say = (n: Need) =>
    n.state === 'have'
      ? tr`already granted`
      : admin
        ? tr`approved when you confirm`
        : tr`needs approval from ${approver} after you confirm`;
  const waits = !!triggerOf(d.when);
  const writes = needs.map((n) => tr`Writes to ${refText(n.ref)}: ${say(n)}`);
  const computer = d.computer
    ? [
        tr`Computer: works on "${d.computer.name}" as ${s.owner.name}. Confirming allows this for every run, until the content changes or it is deleted.`,
        tr`Nobody is watching during a run, and web pages and files it reads may influence what it does on the computer.`,
        ...(s.home.private ? [] : [tr`Everyone in this group can see the results, including what it reads there.`]),
      ]
    : [];
  return {
    id: planCard(s.id, d.version),
    tone: 'waiting',
    title: s.spec
      ? tr`Confirm the change to the scheduled task "${s.spec.title}"`
      : tr`Confirm the scheduled task "${d.title}"`,
    lines: [
      ...changes(s.spec, d),
      tr`Time: ${whenText(d.when)}`,
      ...(waits
        ? onMessages(facts, d)
        : [
            ...upcoming(d, now),
            tr`To do: ${d.what}`,
            tr`Results: ${reportText(d.quiet)}, each run in its own thread`,
            tr`Access: uses the access of ${s.owner.name}${writes.length ? '' : tr`; does not write to any repository`}`,
            ...computer,
            ...writes,
            ...(writes.length
              ? [
                  tr`This write access is used while nobody is watching, and web pages and messages it reads may influence what it does.`,
                ]
              : []),
            ...(caution ? [caution] : []),
          ]),
    ],
    panels: [],
    buttons: [
      { label: tr`Confirm`, value: 'ok', style: 'primary' },
      ...(waits ? [] : [{ label: tr`Confirm and run once first`, value: 'try' }]),
      { label: tr`Cancel`, value: 'no' },
    ],
    note: tr`Only ${s.owner.name} can confirm this, within 24 hours.`,
  };
}

/** When it runs from now on, once it is enabled. */
export const firstLines = (when: When, nextAt: number | undefined, first: boolean): string[] => [
  ...(first ? [tr`The first run is starting.`] : []),
  ...(nextAt === undefined ? [] : [tr`Next run: ${stampIn(when.zone, nextAt)}`]),
  ...(triggerOf(when) ? [tr`It runs as soon as a matching message is posted.`] : []),
];

/** What the confirmation card becomes after it was clicked or lapsed. */
export const planDone = (id: string, title: string, lines: string[], tone: Card['tone'] = 'done'): Card => ({
  ...{ id, tone, title, lines },
  ...NONE,
});

/** A private card to the admins: one card approves everything. */
export function askCard(s: Schedule, spec: Spec, refs: ResourceRef[], soon: boolean): Card {
  const all = refs.map(refText).join(tr`, `);
  return {
    id: jobCard(s.id, spec.version),
    tone: 'waiting',
    title: tr`The scheduled task "${spec.title}" requests write access`,
    lines: [
      ...(soon ? [tr`${s.owner.name}'s own write access expires soon; after that this task can no longer write.`] : []),
      tr`Scheduled by: ${s.owner.name}`,
      tr`Time: ${whenText(spec.when)}`,
      tr`To do: ${spec.what}`,
      ...refs.map((r) => tr`Requests to write to: ${refText(r)}`),
      tr`Once approved, only runs of this scheduled task can write there; the person who scheduled it does not get the access. It ends when the task's instructions are changed or the task is deleted, and can be withdrawn in the admin console at any time.`,
    ],
    panels: [],
    buttons: [
      {
        ...{ label: tr`Approve`, value: 'yes', style: 'primary' },
        confirm: tr`Every future run of "${spec.title}" can write to ${all} without further approval.`,
      },
      { label: tr`Reject`, value: 'reject' },
    ],
  };
}

const RESUME: CardButton = { label: tr`Resume`, value: 'resume', style: 'primary' };
/** It was paused automatically; tells the person who scheduled it in a private message, and one click resumes it. */
export const pauseCard = (s: Schedule, why: string): Card => ({
  id: pausedCard(s.id),
  tone: 'waiting',
  title: tr`The scheduled task "${titleOf(s)}" is paused`,
  lines: [why, tr`When this is sorted out, click "Resume" to go on running as planned.`],
  panels: [],
  buttons: [
    RESUME,
    ...(s.spec && triggerOf(s.spec.when) ? [] : [{ label: tr`Resume and run once first`, value: 'resume-try' }]),
  ],
});

/**
 * Every full hour a run takes, the admins are reminded in a private message. The card number is that of the run's first
 * turn, so "Stop" works the same as in the thread,
 * even if the thread has not been opened yet (it only speaks when there is something new).
 */
export const longRunCard = (s: Schedule, spec: Spec, run: Run, hours: number): Card => {
  const stop = run.turnId !== undefined;
  const hint = stop
    ? tr`The task is still running and was not stopped automatically. To stop it, click "Stop" below.`
    : tr`The task is still running and was not stopped automatically.`;
  return {
    ...planDone(
      stop ? `reply:${run.turnId}` : `long:${run.id}`,
      tr`The scheduled task "${spec.title}" has been running for ${hours} ${plural(hours, 'hour')}`,
      [tr`Scheduled by: ${s.owner.name}`, tr`Planned for: ${stampIn(spec.when.zone, run.plannedAt)}`, hint],
      'info',
    ),
    ...(stop ? { buttons: [{ label: tr`Stop`, value: 'stop' }] } : {}),
    ...(run.topic ? { about: run.topic } : {}),
  };
};

export const titleOf = (s: Schedule) => (s.spec ?? s.draft)?.title ?? tr`Scheduled task`;

/** The status of a run as it is now. */
export function runState(v: ReplyView, quiet: boolean): RunState {
  if (v.phase === 'refused') return 'failed';
  if (v.phase !== 'ended') return 'running';
  if (v.ending.how === 'stopped') return 'stopped';
  if (v.ending.how === 'failed') return 'failed';
  if (v.asking || v.waits.length || v.paused) return 'waiting';
  if (v.watching?.length) return 'running';
  if (v.lapsed || v.denied) return 'failed';
  return quiet && !v.answer.trim() ? 'quiet' : 'done';
}

const MAX_NOTE = 200;
const short = (text: string) => (text.length > MAX_NOTE ? `${text.slice(0, MAX_NOTE)}…` : text);

/** The sentence in the records: the first line of the conclusion, or why it failed. */
export function noteOf(v: Readonly<ReplyView>): string {
  if (v.phase === 'refused') return short(v.facts.join(' '));
  if (v.ending.how === 'failed') return short(v.ending.said);
  if (v.ending.how === 'stopped') return tr`Stopped by ${v.ending.by}`;
  return short(v.denied ?? v.lapsed ?? firstLine(v.answer) ?? '');
}

/**
 * The line in the main chat: the task's name, date and status, replaced with the conclusion when done, so it can be
 * read without opening the thread.
 */
export function entryCard(run: Run, spec: Spec, v: ReplyView, topic: ThreadRef | undefined): Card {
  const { word, tone } = stateOf(v);
  const answer = tone === 'done' ? v.answer.trim() : '';
  return {
    ...{ id: `run:${run.id}`, chat: true, task: `${spec.title} ${stampIn(spec.when.zone, run.plannedAt)}` },
    ...{ tone, title: word, lines: [], ...NONE },
    ...(answer ? { answer } : {}),
    ...(topic ? { about: topic } : {}),
  };
}

/** The first message in the thread. messages: those that started this run (D-135). */
export const openingOf = (s: Schedule, spec: Spec, run: Run, messages: Arrival[]): string => {
  const at = stampIn(spec.when.zone, run.plannedAt);
  const by = s.owner.name;
  return [
    tr`**Scheduled task "${spec.title}"**`,
    messages.length
      ? tr`Started by a message at ${at}, scheduled by ${by} (${whenText(spec.when)})`
      : tr`Planned for ${at}, scheduled by ${by} (${whenText(spec.when)})`,
    ...messages.map((m) => `- ${m.sender}: ${firstLine(m.text) ?? ''}`),
    '',
    spec.what,
  ].join('\n');
};
