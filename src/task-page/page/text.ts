// Escaping, and how times are written.
import { language, tr } from '../../lang/index.ts';
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** In lists the name of the group is enough, without saying "group" every time. */
export const placeOf = (place: string) => place.replace(/^(?:群组「(.+)」|(?:The g|G)roup "(.+)")$/, '$1$2');

const [MINUTE, HOUR, DAY] = [60_000, 3600_000, 24 * 3600_000];
const two = (n: number) => String(n).padStart(2, '0');
export const clockOf = (d: Date) => `${d.getHours()}:${two(d.getMinutes())}`;
/** How many days from midnight today: today is 0, yesterday -1, tomorrow 1. */
export const daysFrom = (at: number, now: number) =>
  Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);

const DAYS: Record<number, string> = { [-1]: tr`Yesterday`, 0: tr`Today`, 1: tr`Tomorrow` };
const dayOf = (at: number, now: number) => {
  const d = new Date(at);
  return DAYS[daysFrom(at, now)] ?? d.toLocaleDateString(language, { month: 'short', day: 'numeric' });
};

export function ago(at: number, now: number): string {
  const past = now - at;
  if (past < MINUTE) return tr`just now`;
  if (past < HOUR) return tr`${Math.floor(past / MINUTE)} min ago`;
  if (daysFrom(at, now) === 0) return tr`${Math.floor(past / HOUR)}h ago`;
  return dayOf(at, now);
}

export const when = (at: number, now: number) => `${dayOf(at, now)} ${clockOf(new Date(at))}`;
