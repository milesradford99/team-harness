// Times on cards, in the time zone of the machine the service runs on.
const pad = (n: number) => String(n).padStart(2, '0');

/** Such as "12-29 14:05". */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** For today, only hours and minutes. */
export function shortClock(ms: number): string {
  const text = clock(ms);
  return new Date(ms).toDateString() === new Date().toDateString() ? text.slice(-5) : text;
}
