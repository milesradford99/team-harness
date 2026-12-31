// team-harness key: add, replace and delete credentials. Values only come from the keyboard or a pipe, never from the
// command line, where they would end up in the shell history and the process list.
import type { DatabaseSync } from 'node:sqlite';
import { daysLeft, type KeyInfo, ownKey, type Secrets } from '../config/index.ts';
import { createSystems } from '../gateway/index.ts';
import { plural, tr } from '../lang/index.ts';
import { ToolStore } from '../tools/index.ts';
import { Prompt } from './prompt.ts';

/** Reminders start this many days before. */
export const SOON = 14;

/** What the usage column says if no system uses it. */
export const UNUSED = tr`not used`;

/**
 * What each credential is for: those used by the service itself say so; for the rest, which systems or tools refer to
 * it.
 */
export function usedBy(name: string, db: DatabaseSync): string {
  const own = ownKey(name);
  if (own) return own;
  const systems = createSystems(db).list();
  const users = systems.filter((s) => [s.keys?.read, s.keys?.write, s.issue?.key].includes(name)).map((s) => s.name);
  const tools = new ToolStore(db).list().filter((e) => Object.values(e.tool.keys).includes(name));
  users.push(...tools.map((e) => tr`the tool ${e.tool.name}`));
  return users.length ? tr`used by ${users.join(tr`, `)}` : UNUSED;
}

/** A reminder for one that has expired or soon will; undefined if none is needed. */
export function expiryWarning(k: KeyInfo): string | undefined {
  const left = daysLeft(k);
  if (left === undefined || left > SOON) return undefined;
  const when =
    left < 0 ? tr`expired on ${k.expires}` : tr`expires on ${k.expires}, ${left} ${plural(left, 'day')} left`;
  return tr`The credential ${k.name} ${when}${k.owner ? tr`; owner: ${k.owner}` : ''}`;
}

export function listKeys(secrets: Secrets, db: DatabaseSync): string {
  const lines = secrets.list().map((k) => {
    const facts = [usedBy(k.name, db), k.owner && tr`owner ${k.owner}`, k.expires && tr`expires on ${k.expires}`];
    return tr`${k.name}: ${facts.filter(Boolean).join(tr`; `)}`;
  });
  return lines.join('\n') || tr`No credentials yet. To add one: team-harness key set <name>`;
}

export async function setKey(secrets: Secrets, info: KeyInfo): Promise<string> {
  const prompt = new Prompt();
  try {
    const had = secrets.list().find((k) => k.name === info.name);
    const value = await prompt.secret(tr`${had ? tr`new ` : ''}credential ${info.name}`);
    // The owner usually stays the same when a credential is replaced; the expiry date always changes and is not carried
    // over.
    secrets.set({ ...(had?.owner ? { owner: had.owner } : {}), ...info }, value);
    return tr`Credential ${info.name} ${had ? tr`replaced` : tr`saved`}; effective immediately.`;
  } finally {
    prompt.close();
  }
}
