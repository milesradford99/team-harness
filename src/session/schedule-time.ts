// When scheduled tasks run (D-101, D-135): when next, whether it is written correctly, and how to show it. Time zones and
// daylight saving are handled by croner; all pure functions.
import { Cron } from 'croner';
import { tr } from '../lang/index.ts';

/** Which messages start a run (D-135): from this sender, with any one of the words in them. */
export interface Trigger {
  /** id is opaque and comes from the history the bot reads (HistoryMessage.from). */
  from: { id: string; name: string };
  words: string[];
  /** How many runs a day at most. */
  max: number;
}

/**
 * cron: a cycle in five fields; at: a single local time, written as "2026-12-28 15:00"; on: whenever a matching message
 * is posted, so it has no next time. zone is an IANA time zone name.
 */
export type When = { cron: string; zone: string } | { at: string; zone: string } | { on: Trigger; zone: string };

export const triggerOf = (w: When): Trigger | undefined => ('on' in w ? w.on : undefined);
const plain = (text: string) => text.toLowerCase();
/** Whether one of the words is in the text, in whatever case. */
export const hasWord = ({ words }: Pick<Trigger, 'words'>, text: string): boolean =>
  words.some((w) => plain(text).includes(plain(w)));
/** The planned time is gone for good. One that waits for messages has none. */
export const isOver = (w: When, now: number): boolean => !triggerOf(w) && nextRun(w, now) === undefined;

/** Guards against spending money without end while nobody is watching: at most 96 times a day. */
export const MIN_GAP_MS = 15 * 60_000;
/** Looking at the gaps between this many runs is enough: even irregular ones repeat within a day. */
const LOOK = 100;
const AT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const DAYS = [tr`Sun`, tr`Mon`, tr`Tue`, tr`Wed`, tr`Thu`, tr`Fri`, tr`Sat`];

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const jobOf = (w: Exclude<When, { on: Trigger }>) =>
  'cron' in w
    ? new Cron(w.cron, { timezone: w.zone, mode: '5-part', paused: true })
    : new Cron(`${w.at.replace(' ', 'T')}:00`, { timezone: w.zone, paused: true });

/** The next few times after after; fewer if there are no more, and none if it waits for messages. */
export const nextRuns = (w: When, after: number, n: number): number[] =>
  'on' in w
    ? []
    : jobOf(w)
        .nextRuns(n, new Date(after))
        .map((d) => d.getTime());

export const nextRun = (w: When, after: number): number | undefined => nextRuns(w, after, 1)[0];

/** The latest time between from and now; from itself is one. */
export function latestRun(w: When, from: number, now: number): number {
  let last = from;
  for (;;) {
    // After a long downtime, goes on batch by batch.
    const past = nextRuns(w, last, LOOK).filter((t) => t <= now);
    if (!past.length) return last;
    last = past.at(-1) as number;
  }
}

/** Whether it is written correctly; if not, returns the reason for the agent. */
export function whyBad(w: When, now: number): string | undefined {
  try {
    new Intl.DateTimeFormat('en', { timeZone: w.zone });
  } catch {
    return `The time zone ${w.zone} does not exist. Use an IANA time zone name, such as Asia/Shanghai.`;
  }
  if ('on' in w) return undefined;
  if ('at' in w) {
    if (!AT.test(w.at)) return 'Write at as a local time like "2026-12-28 15:00".';
    try {
      return nextRun(w, now) === undefined ? `${w.at} has already passed. Choose a time in the future.` : undefined;
    } catch {
      return `${w.at} is not a valid time.`;
    }
  }
  let runs: number[];
  try {
    runs = nextRuns(w, now, LOOK);
  } catch {
    return 'cron is not valid. Write five fields: minute hour day month weekday. Every day at 9:00 is 0 9 * * *.';
  }
  if (!runs.length) return 'This cron never comes due. Check the date.';
  const tight = runs.some((t, i) => i > 0 && t - (runs[i - 1] as number) < MIN_GAP_MS);
  return tight ? 'Runs must be at least 15 minutes apart. Use 15 minutes or more, and tell the user.' : undefined;
}

const two = (n: string | number) => String(n).padStart(2, '0');
const isNumber = (s: string) => /^\d+$/.test(s);
const isList = (s: string) => /^\d+(,\d+)*$/.test(s);

/** Which times of the day; undefined if it cannot tell. */
function clockOf(m: string, h: string): string | undefined {
  if (isNumber(m) && isList(h))
    return h
      .split(',')
      .map((x) => `${two(x)}:${two(m)}`)
      .join(tr`, `);
  return undefined;
}

function dayOf(day: string, month: string, week: string): string | undefined {
  if (month !== '*') return undefined;
  if (day === '*' && week === '*') return tr`every day`;
  if (day === '*' && week === '1-5') return tr`weekdays`;
  if (day === '*' && isList(week))
    return tr`every ${week
      .split(',')
      .map((d) => DAYS[Number(d) % 7])
      .join(tr`, `)}`;
  if (week === '*' && day.toUpperCase() === 'L') return tr`last day of every month`;
  return week === '*' && isList(day) ? tr`day ${day.replaceAll(',', tr`, `)} of every month` : undefined;
}

function words(cron: string): string {
  const [m = '', h = '', day = '', month = '', week = ''] = cron.trim().split(/\s+/);
  const days = dayOf(day, month, week);
  const at = clockOf(m, h);
  if (days && at) return `${days} ${at}`;
  if (days && h === '*') {
    const every = days === tr`every day` ? '' : `${days} `;
    const step = /^\*\/(\d+)$/.exec(m)?.[1];
    if (step) return tr`${every}every ${step} minutes`;
    if (isNumber(m)) return tr`${every}every hour${m === '0' ? '' : tr` at minute ${m}`}`;
  }
  const hours = /^\*\/(\d+)$/.exec(h)?.[1];
  if (days === tr`every day` && hours && isNumber(m)) return tr`every ${hours} hours`;
  // If it cannot tell, shows it as it is; the card lists the next few runs anyway.
  return tr`cron: ${cron}`;
}

export const quoted = (text: string) => tr`"${text}"`;
/** Such as `when "etfpulse" posts a message with "A" or "B", at most 20 times a day`. */
const messageText = ({ from, words, max }: Trigger) =>
  tr`when "${from.name}" posts a message with ${words.map(quoted).join(tr` or `)}, at most ${max} times a day`;

/** Such as "every day 09:00"; the time zone is only written if it differs from the service's. */
export function whenText(w: When): string {
  if ('on' in w) return messageText(w.on);
  const text = 'cron' in w ? words(w.cron) : tr`once, ${w.at}`;
  return w.zone === localZone() ? text : tr`${text} (${w.zone})`;
}

/** A moment in that time zone, such as "12-28 09:00". */
export function stampIn(zone: string, ms: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    ...{ timeZone: zone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}
