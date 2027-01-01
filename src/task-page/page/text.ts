// Escaping, and how times are written.
import { language, tr } from '../../lang/index.ts';
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** In lists the name of the group is enough, without saying "group" every time. */
export const placeOf = (place: string) => place.replace(/^(?:群组「(.+)」|(?:The g|G)roup "(.+)")$/, '$1$2');

const [MINUTE, HOUR, DAY] = [60_000, 3600_000, 24 * 3600_000];
const two = (n: number) => String(n).padStart(2, '0');
const formatOf = (timeZone: string | undefined) =>
  new Intl.DateTimeFormat('en', {
    ...{ ...(timeZone ? { timeZone } : {}), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric' },
    ...{ hour: 'numeric', minute: 'numeric', second: 'numeric' },
  });
let zone: string | undefined;
let format = formatOf(undefined);
/** How far the clock there is ahead of UTC in a minute. Asking the browser takes long, and every row asks several times. */
const ahead = new Map<number, number>();
export const zoneNow = () => zone;
/** Times are written in this zone from now on (D-129); without one, or if this browser does not know it, in its own. */
export function useZone(name: string | undefined) {
  if (name === zone) return;
  zone = name;
  ahead.clear();
  try {
    format = formatOf(name);
  } catch {
    format = formatOf(undefined);
  }
}

/** What calendar and clock show there at that moment, to be read from the UTC fields. */
function wallOf(at: number): Date {
  const minute = Math.floor(at / MINUTE);
  const known = ahead.get(minute) ?? aheadAt(minute * MINUTE);
  ahead.set(minute, known);
  return new Date(at + known);
}
function aheadAt(at: number): number {
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)])) as Record<
    string,
    number
  >;
  const { year = 0, month = 1, day, hour, minute, second } = p;
  return Date.UTC(year, month - 1, day, hour, minute, second) - at;
}

/** When it is this hour there, that many days after the day of at. */
export function momentOf(at: number, days: number, hour: number): number {
  const d = wallOf(at);
  const wall = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, hour);
  // The first guess may be on the other side of a change to daylight saving time, the second one is not.
  const near = (guess: number) => wall - (wallOf(guess).getTime() - guess);
  return near(near(wall));
}

export const clockOf = (at: number) => {
  const d = wallOf(at);
  return `${d.getUTCHours()}:${two(d.getUTCMinutes())}`;
};
/** How many days from midnight today: today is 0, yesterday -1, tomorrow 1. */
export const daysFrom = (at: number, now: number) => {
  const [a, b] = [at, now].map((t) => Math.floor(wallOf(t).getTime() / DAY)) as [number, number];
  return a - b;
};

const DATE = new Intl.DateTimeFormat(language, { timeZone: 'UTC', month: 'short', day: 'numeric' });
const DAYS: Record<number, string> = { [-1]: tr`Yesterday`, 0: tr`Today`, 1: tr`Tomorrow` };
const dayOf = (at: number, now: number) => DAYS[daysFrom(at, now)] ?? DATE.format(wallOf(at));

export function ago(at: number, now: number): string {
  const past = now - at;
  if (past < MINUTE) return tr`just now`;
  if (past < HOUR) return tr`${Math.floor(past / MINUTE)} min ago`;
  if (daysFrom(at, now) === 0) return tr`${Math.floor(past / HOUR)}h ago`;
  return dayOf(at, now);
}

export const when = (at: number, now: number) => `${dayOf(at, now)} ${clockOf(at)}`;
