// Which time zones can be chosen (D-129). The name goes into TZ, and there it has to suit both Node and the system's own
// programs such as date, which silently use UTC for a name they do not know.
import { tr } from '../lang/index.ts';

/**
 * Names Node still lists that the time zone database has since replaced. Current systems no longer install the old ones
 * by default.
 */
const RENAMED: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** All names to choose from. */
export const timezones = (): string[] =>
  ['UTC', ...Intl.supportedValuesOf('timeZone').map((z) => RENAMED[z] ?? z)].sort();

/** How far it is from UTC at the moment, such as "UTC+8". */
export function offsetOf(zone: string): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts();
  return (parts.find((p) => p.type === 'timeZoneName')?.value ?? '').replace('GMT', 'UTC');
}

/**
 * Checks the name in the settings and gives it back as the system writes it, since file names there are case-sensitive.
 */
export function timezoneIn(value: unknown): { timezone?: string } {
  if (value === undefined) return {};
  try {
    // Node also takes offsets such as +08:00, which mean something else in TZ.
    if (typeof value !== 'string' || !/^[a-z]/i.test(value)) throw new Error();
    const known = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
    const name = timezones().find((z) => z.toLowerCase() === value.toLowerCase());
    return { timezone: name ?? RENAMED[known] ?? value };
  } catch {
    throw new Error(tr`timezone must be the IANA name of a time zone, such as Asia/Shanghai.`);
  }
}
