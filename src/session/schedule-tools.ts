// The agent's three tools for scheduled tasks (D-101): only in turns where someone is speaking. Who scheduled it and in
// which chat is filled in by the service; what the agent says does not count (INV-15).
import type { ChannelAdapter, Identity, ResourceRef, ThreadRef, ToolField, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { sameOne } from './running.ts';
import { refText, reportText, titleOf } from './schedule-cards.ts';
import { type ComputerNames, computerOf, ON_COMPUTER } from './schedule-computers.ts';
import { CHANGES, MAX_NAME, MAX_WHAT, SCHEDULE_TOOLS, type ScheduleTool } from './schedule-guide.ts';
import { scheduleBot, scheduleDest } from './schedule-place.ts';
import { type Source, sourceOf } from './schedule-source.ts';
import type { Run, Schedule, ScheduleState, ScheduleStore, Spec } from './schedule-store.ts';
import { localZone, stampIn, triggerOf, type When, whenText, whyBad } from './schedule-time.ts';
import type { Schedules } from './schedules.ts';
import type { SessionStore, Turn } from './store.ts';
import { AGAIN, AUTOMATIC, numberOf, RESTART } from './turn-kinds.ts';

type Input = Record<string, unknown>;

export interface ScheduleToolsOptions {
  store: ScheduleStore;
  sessions: SessionStore;
  schedules: Schedules;
  channel: Pick<ChannelAdapter, 'earlier'>;
  botName?: ((bot?: string) => string | undefined) | undefined;
  /**
   * For a task the front started, the confirmation card goes to its main chat, so nobody has to look for it in the
   * thread.
   */
  chatOf: (turn: Turn) => ThreadRef | undefined;
  /** The requester's own computers (D-134). */
  computers: () => ComputerNames;
}

const number = (v: unknown) => (typeof v === 'number' ? v : undefined);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export const STATE_TEXT: Record<ScheduleState, string> = {
  draft: tr`Waiting to be confirmed`,
  asking: tr`Needs an approval`,
  active: tr`Enabled`,
  paused: tr`Paused`,
  ended: tr`Ended`,
  deleted: tr`Deleted`,
};
const RUN_TEXT: Record<Run['state'], string> = {
  running: tr`In progress`,
  waiting: tr`Needs attention`,
  done: tr`Done`,
  quiet: tr`Nothing new`,
  failed: tr`Not completed`,
  stopped: tr`Stopped`,
  missed: tr`Missed`,
  skipped: tr`Skipped`,
};
export const runText = (r: Run) => `${RUN_TEXT[r.state]}${r.note ? tr`: ${r.note}` : ''}`;

/** source: whose messages it waits for; missing if it runs by time. */
function whenOf({ cron, at, timezone }: Input, old: When | undefined, source: Source | undefined): When {
  const zone = text(timezone) ?? old?.zone ?? localZone();
  if (source) return { on: source.trigger, zone };
  const [c, a] = [text(cron), text(at)];
  if (c && a) throw new Error('Give either cron or at: cron to repeat it, at to run it once.');
  if (c) return { cron: c, zone };
  if (a) return { at: a, zone };
  if (!old)
    throw new Error(
      'The time is missing: give cron to repeat it, at to run it once, or words to run it for messages. If the user did not make it clear, ask first.',
    );
  return { ...old, zone };
}

function writesOf(v: unknown, old: ResourceRef[]): ResourceRef[] {
  const given = text(v);
  if (!given) return old;
  if (/^(none|无)$/i.test(given)) return [];
  const refs = given.split(/[,，、\s]+/).filter(Boolean);
  return [...new Set(refs)].map((r) => {
    const at = r.indexOf('/');
    if (at < 1 || at === r.length - 1)
      throw new Error(`Write "${r}" in writes as "system/resource", such as github/acme/order-docs.`);
    return { system: r.slice(0, at), name: r.slice(at + 1) };
  });
}

type Want = Omit<Spec, 'version' | 'rev'>;

/** Combines what was given with the original; if something is wrong, says how to fix it. */
function specOf(i: Input, old: Spec | undefined, source: Source | undefined): Want {
  const title = text(i.title) ?? old?.title;
  const what = text(i.what) ?? old?.what;
  if (!title || !what) throw new Error('A new one needs title and what.');
  if ([...title].length > MAX_NAME) throw new Error(`title can have at most ${MAX_NAME} characters. Make it shorter.`);
  if (what.length > MAX_WHAT)
    throw new Error(
      `what can have at most ${MAX_WHAT} characters, because the requester checks every word on the card. Put longer material in a file in a repository and give its path in what.`,
    );
  const when = whenOf(i, old?.when, source);
  const bad = whyBad(when, Date.now());
  if (bad) throw new Error(bad);
  const quiet = i.report === undefined ? (old?.quiet ?? !!source) : i.report === 'news';
  const writes = writesOf(i.writes, source ? [] : (old?.writes ?? []));
  if (source && writes.length)
    throw new Error(
      'A task that runs for messages can only read, because others write the messages. Leave out writes, and tell the user.',
    );
  return { title, what, when, quiet, writes, computer: old?.computer };
}

const trigger = (s: Spec | undefined) => s && triggerOf(s.when);
/** Whether it is to run for messages: asked for now, or already so and no time was given. */
function waitsFor({ words, daily, cron, at }: Input, old: Spec | undefined): boolean {
  const timed = !!text(cron) || !!text(at);
  if (timed && text(words)) throw new Error('Give only one of cron, at and words.');
  if (timed) return false;
  if (daily !== undefined && !text(words) && !trigger(old)) throw new Error('daily only goes with words.');
  return !!text(words) || !!trigger(old);
}

/** One that continues after a restart or interruption is still doing the interrupted turn. */
function originOf(sessions: SessionStore, turn: Turn): Turn {
  const id = numberOf(turn, RESTART) ?? numberOf(turn, AGAIN);
  const before = id === undefined ? undefined : sessions.turn(id);
  return before ? originOf(sessions, before) : turn;
}

/**
 * Whether it belongs to this chat goes by where it really runs and which bot runs it; the first bot's private chat
 * (where notices go out) also manages their own tasks run by other bots.
 */
function here(s: Schedule, t: ThreadRef, who: Identity): boolean {
  const dest = scheduleDest(s);
  if (dest.space === t.space && dest.bot === t.bot) return true;
  // The first bot sends the private notices; replying to it, people can find and manage their own scheduled tasks run
  // by other bots.
  return !!t.private && !t.bot && sameOne(s.owner, who) && scheduleBot(s) !== undefined;
}

/** Scheduled here and since moved to the team group: the original chat only says so and no longer acts on it. */
const movedAway = (s: Schedule, t: ThreadRef) =>
  !!s.movedTo &&
  s.home.space === t.space &&
  s.movedTo !== t.space &&
  (scheduleBot(s) === t.bot || s.home.bot === t.bot);

export function scheduleTools(o: ScheduleToolsOptions, turn: Turn): TurnTool[] {
  const { store, sessions, schedules, channel, chatOf, botName } = o;
  const said = sessions.turn(turn.replyId) ?? turn;
  // A turn nobody spoke in cannot schedule anything for them. The tools are still there: the list is the same every
  // turn, or the model's cache would break.
  // A request made by a person may continue by itself later (a result arrived, another task sent a message), so the
  // current turn counts too.
  const spoken = () => {
    if ([said, originOf(sessions, turn)].some((t) => AUTOMATIC.some((k) => t.messageId.startsWith(k))))
      throw new Error(
        'This round was not started by the user, so scheduled tasks cannot be created or changed. If it would help, suggest it to the user in your answer.',
      );
  };
  const { commander, thread } = said;
  const all = () => store.all().filter((s) => here(s, thread, commander));
  const away = () => store.all().filter((s) => movedAway(s, thread) && !here(s, thread, commander));
  const find = (id: unknown): Schedule => {
    const s = all().find((x) => x.id === Number(id));
    if (s) return s;
    const m = away().find((x) => x.id === Number(id));
    if (m)
      throw new Error(
        `Scheduled task #${m.id} "${titleOf(m)}" has moved to the team group. It can be viewed and changed there.`,
      );
    throw new Error(`This chat has no scheduled task #${id}. Use list_schedules to see which there are.`);
  };
  const calls: Record<ScheduleTool, TurnTool['call']> = {
    schedule_task: async (i) => {
      spoken();
      const base = i.id === undefined ? undefined : find(i.id);
      if (base && (base.owner.id !== commander.id || base.owner.channel !== commander.channel))
        throw new Error(
          `Only ${base.owner.name} can change this scheduled task, because it runs with their permissions.`,
        );
      const old = base?.draft ?? base?.spec;
      const chat = chatOf(turn) ?? thread;
      const source = waitsFor(i, old)
        ? await sourceOf(
            channel,
            chat,
            { words: text(i.words), daily: number(i.daily) },
            said.brief?.quoted,
            trigger(old),
          )
        : undefined;
      const given = specOf(i, old, source);
      const want = { ...given, computer: computerOf(o.computers(), said, i.computer, given, !!base?.movedTo) };
      const { id, needs } = await schedules.draft(commander, chat, want, base, source?.samples);
      const ask = needs.filter((n) => n.state === 'ask').map((n) => refText(n.ref));
      const more = ask.length
        ? ` Writing to ${ask.join(', ')} needs an admin's approval, which the service requests after confirmation.`
        : '';
      return `Drafted #${id}, and sent ${commander.name} a card to confirm: ${whenText(want.when)}; ${reportText(want.quiet)}.${more} Tell the user to check the card and confirm. It does not run before that.`;
    },
    list_schedules: async () => {
      const lines = all().map((s) => lineOf(store, s, thread, botName));
      const gone = away().map(
        (s) => `#${s.id} ${titleOf(s)}: moved to the team group, where it can be viewed and changed`,
      );
      const out = [...lines, ...gone];
      return `${out.join('\n') || 'There are no scheduled tasks in this chat.'}\nOnly those that run in this chat are listed. The user can see others in their own chat or on the task page.`;
    },
    change_schedule: async ({ id, action }) => {
      spoken();
      const s = find(id);
      const what = CHANGES.find((x) => x === action);
      if (!what) throw new Error(`action must be one of ${CHANGES.join(', ')}.`);
      const r = schedules.change(s, what, commander);
      if (!r.ok) throw new Error(r.text);
      return `"${titleOf(s)}": ${r.text}.`;
    },
  };
  const more = o.computers().offered(said) ? { computer: ON_COMPUTER } : {};
  return Object.entries(SCHEDULE_TOOLS).map(([name, t]) => ({
    ...{ name, ...t, input: { ...t.input, ...(name === 'schedule_task' ? more : {}) } as Record<string, ToolField> },
    call: calls[name as ScheduleTool],
  }));
}

function lineOf(
  store: ScheduleStore,
  s: Schedule,
  thread: ThreadRef,
  botName?: (bot?: string) => string | undefined,
): string {
  const spec = (s.spec ?? s.draft) as Spec;
  const last = store.runs(s.id, 1)[0];
  const state = `${STATE_TEXT[s.state]}${s.why ? ` (${s.why})` : ''}${s.spec && s.draft ? ', with a change waiting for confirmation' : ''}`;
  const bot = scheduleBot(s);
  const via = bot !== thread.bot ? botName?.(bot) : undefined;
  return [
    `#${s.id} ${spec.title}`,
    `${whenText(spec.when)}, ${reportText(spec.quiet)}`,
    ...[`scheduled by ${s.owner.name}`, state],
    ...(via ? [`run by "${via}"`] : []),
    ...(spec.computer ? [`works on the computer "${spec.computer.name}"`] : []),
    ...(s.nextAt ? [`next run ${stampIn(spec.when.zone, s.nextAt)}${s.skip ? ' (will be skipped)' : ''}`] : []),
    ...(last ? [`last run ${stampIn(spec.when.zone, last.plannedAt)} ${runText(last)}`] : []),
    `content: ${spec.what.replace(/\s+/g, ' ').slice(0, 200)}`,
  ].join('; ');
}
