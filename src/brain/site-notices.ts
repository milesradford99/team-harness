// When a website login no longer works or a captcha has to be solved, asks the admins in a private message to handle it
// in the admin console (D-93).

import { tr } from '../lang/index.ts';
import type { Alarm } from './line.ts';

/**
 * Without a login every call fails, so the same site is only mentioned again after this long, to avoid flooding. If the
 * platform stopped by itself there are no more calls, so that is always mentioned.
 */
const QUIET_MS = 6 * 3600_000;

export function siteNotices(alarm: (a: Alarm) => void, now = Date.now) {
  const told = new Map<string, number>();
  return (tool: string, site: string, paused = false) => {
    const key = `${tool}/${site}`;
    if (!paused && now() - (told.get(key) ?? -QUIET_MS) < QUIET_MS) return;
    told.set(key, now());
    const stopped = paused ? tr`To protect the account from restrictions, everything on ${site} has been paused. ` : '';
    const line = tr`${stopped}Open ${tool} under "External tools" in the admin console and sign in or complete the verification under "Website logins". It takes effect at once.`;
    alarm({ bad: true, title: tr`${site} needs a sign-in or a verification`, line });
  };
}
