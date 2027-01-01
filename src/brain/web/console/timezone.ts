// The time zone in the general settings (D-129): what it is now, and a menu to choose another one.
import { offsetOf, timezones } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { machineZone } from '../../zone.ts';
import { type Act, change, settingsOf, type Web } from '../context.ts';
import { type Html, html, when } from '../html.ts';
import { button, form, menu, row, select } from '../ui.ts';

const named = (zone: string) => tr`${zone} (${offsetOf(zone)})`;
const MACHINE = tr`${named(machineZone)}, same as this machine`;

export function timezoneRow(w: Web): Html {
  const now = settingsOf(w)?.timezone;
  const names = timezones();
  // One written into the file by hand may not be in the list.
  const all = now && !names.includes(now) ? [now, ...names] : names;
  const choices: [string, string][] = [['', MACHINE], ...all.map((z): [string, string] => [z, named(z)])];
  const body = form(
    'timezone',
    tr`Saving`,
    html`<div class="fill">${select('zone', tr`Time zone`, choices, now)}</div>`,
    html`<p class="tip">${tr`Existing scheduled tasks keep running at the same moments as before, in the time zone they were arranged in.`}</p>`,
    html`<div class="end">${button(tr`Save`, 'mini')}</div>`,
  );
  return row({
    title: html`<b>${tr`Time zone: ${now ? named(now) : MACHINE}`}</b>`,
    note: tr`For messages, the admin console, the task page, new scheduled tasks and the time agents see. Current time: ${when(Date.now())}.`,
    action: menu('timezone', tr`Change the time zone`, tr`Change`, body, 'btn quiet mini'),
  });
}

export const timezoneActs: Record<string, Act> = {
  timezone: (w, f) => {
    if (!settingsOf(w)) return { bad: tr`The settings cannot be read, so nothing was saved.` };
    change(w, { timezone: f.get('zone') || undefined });
    return { good: tr`Saved.` };
  },
};
