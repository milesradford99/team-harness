// Sends the admins a private message when a credential is about to expire: once 14 days before, once 3 days before and
// once when it has expired. The self-check and the reminders at startup are only seen by those who look.
import type { DatabaseSync } from 'node:sqlite';
import { daysLeft, type KeyInfo, type LoginFiles } from '../config/index.ts';
import { plural, tr } from '../lang/index.ts';
import { type Tool, ToolStore } from '../tools/index.ts';
import { expiryWarning, SOON, usedBy } from './keys.ts';
import type { Alarm } from './line.ts';
import { loginProblem } from './tool-logins.ts';

const URGENT = 3;
const stageOf = (left: number) => (left < 0 ? 'gone' : left <= URGENT ? 'urgent' : 'soon');

/** What was said is recorded in notice_cursors and not repeated after a restart. */
const onceIn = (db: DatabaseSync) =>
  db.prepare('INSERT INTO notice_cursors (source, id) VALUES (?, 1) ON CONFLICT DO NOTHING');

/** What to say now; a new expiry date starts over. */
export function expiring(db: DatabaseSync, keys: KeyInfo[]): Alarm[] {
  const once = onceIn(db);
  return keys.flatMap((k) => {
    const [title, left] = [expiryWarning(k), daysLeft(k)];
    if (!title || left === undefined) return [];
    if (!once.run(`key:${k.name}:${k.expires}:${stageOf(left)}`).changes) return [];
    const line = tr`${usedBy(k.name, db)}. Replace it under "Overview" in the admin console, or run team-harness key set ${k.name}.`;
    return [{ bad: true, title, line }];
  });
}

/**
 * A sign-in that no longer works, or is close to the last day to sign in again. Tools never signed in do not count,
 * that was said when they were enabled; disabled tools are not mentioned.
 */
function warningOf(files: LoginFiles, t: Tool): { title: string; stage: string; gone: boolean } | undefined {
  if (!t.login || !files.names().includes(t.name)) return undefined;
  const problem = loginProblem(files, t);
  if (problem !== undefined) return { title: tr`Tool ${t.name}: ${problem}`, stage: problem, gone: true };
  const { expires } = files.get(t.name) ?? {};
  const left = daysLeft({ name: t.name, ...(expires ? { expires } : {}) });
  if (left === undefined || left > SOON) return undefined;
  const when = left < 0 ? tr`expired on ${expires}` : tr`expires on ${expires}, ${left} ${plural(left, 'day')} left`;
  return { title: tr`The sign-in of the tool ${t.name} ${when}`, stage: stageOf(left), gone: left < 0 };
}

export const loginWarnings = (db: DatabaseSync, files: LoginFiles) =>
  new ToolStore(db).list().flatMap(({ tool, off }) => {
    const w = off ? undefined : warningOf(files, tool);
    return w ? [{ name: tool.name, ...w }] : [];
  });

/** What to say now; signing in again starts over, and a different reason is told again. */
export function loginsEnding(db: DatabaseSync, files: LoginFiles): Alarm[] {
  const once = onceIn(db);
  return loginWarnings(db, files).flatMap(({ name, title, stage, gone }) => {
    if (!once.run(`login:${name}:${files.signedAt(name)}:${stage}`).changes) return [];
    const line = tr`${gone ? tr`This tool cannot be used for now` : tr`After that this tool can no longer be used`}. Sign in again under "External tools" in the admin console.`;
    return [{ bad: true, title, line }];
  });
}
