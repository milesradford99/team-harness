// When the configuration of a connected system is acceptable, how it is described to admins, and how it takes effect:
// shared by the command on the machine (connect.ts) and the cards for drafts (drafts.ts).
import type { DatabaseSync } from 'node:sqlite';
import { LOCAL, ownKey, type Secrets } from '../config/index.ts';
import type { Identity, PressResult } from '../contracts/index.ts';
import { createSystems, type System, type SystemConfig } from '../gateway/index.ts';
import { plural, tr } from '../lang/index.ts';
import { checkNames, Grants } from '../policy/index.ts';
import { TOOL_SYSTEM } from '../tools/index.ts';

export const keyNames = (c: SystemConfig) =>
  [...new Set([c.keys?.read, c.keys?.write, c.issue?.key])].filter((k) => k !== undefined);

/** Throws an explanation for what must not be connected, whoever confirms it. */
export function refuseBad(c: SystemConfig) {
  const own = keyNames(c).find(ownKey);
  if (own)
    throw new Error(
      tr`${own} is a credential used by the service itself and cannot be used for a connected system. Save the credential under another name.`,
    );
  if (c.name === TOOL_SYSTEM)
    throw new Error(tr`${TOOL_SYSTEM} is a name used by server-side tools. Choose another name.`);
  if (c.name === LOCAL)
    throw new Error(tr`${LOCAL} is the name used by projects without a remote repository. Choose another name.`);
  checkNames(c.resources, c.sensitive ?? []);
}

/**
 * Conditions that only apply if the underlying account is a super account (D-57): all attack cases are blocked, the
 * credential has an owner and an expiry date on record, and the admin knows that the list is the only line of defense.
 */
export function superuserProblem(c: SystemConfig, secrets: Secrets, leaks: string[]): string | undefined {
  if (leaks.length)
    return tr`With a super account, all attack cases must be blocked. Remove the endpoints listed above from the configuration and try again.`;
  const infos = secrets.list();
  const loose = [c.keys?.read, c.keys?.write].find((k) => {
    const info = infos.find((i) => i.name === k);
    return k && !(info?.owner && info.expires);
  });
  return (
    loose &&
    tr`The credential of a super account needs an owner and an expiry date: team-harness key set ${loose} --owner <name> --expires <date>`
  );
}

export function describe(c: System, secrets: Secrets): string {
  const key = (n: string) => `${n}${secrets.get(n) ? '' : tr` (not set; run team-harness key set ${n})`}`;
  const fixed = (n: string | undefined) => (n ? key(n) : tr`none`);
  const keys =
    c.issue?.kind === 'feishu-app'
      ? tr`Uses the identity of the Feishu app ${c.issue.id}; tokens are valid for 2 hours. App Secret ${key(c.issue.key)}`
      : c.issue
        ? tr`The GitHub App ${c.issue.id} issues temporary tokens, limited to the repository in use, separate for reading and writing, valid for 1 hour. Private key ${key(c.issue.key)}`
        : tr`read ${fixed(c.keys?.read ?? c.keys?.write)}, write ${c.keys?.write ? key(c.keys.write) : tr`not set, read-only`}`;
  const writes = c.routes.filter((r) => r.access !== 'read' && (r.method ?? ['GET']).some((m) => m !== 'GET')).length;
  const more = `${c.git ? tr`, git fetch and push` : ''}${c.graphql ? tr`, GraphQL` : ''}`;
  const what = c.git ? tr`repositories` : tr`resources`;
  return [
    tr`${c.name}: ${c.hosts.join(tr`, `)}${c.superuser ? tr` (super account)` : ''}${c.off ? tr` (disabled)` : ''}`,
    tr`  Credentials: ${keys}`,
    tr`  Allowed: ${c.routes.length} ${plural(c.routes.length, 'endpoint')} (${writes} can write)${more}; everything else is refused`,
    tr`  Business ${what} (readable by all enabled groups): ${c.resources.join(tr`, `) || tr`none`}`,
    tr`  Sensitive ${what} (readable only by the groups named): ${c.sensitive?.join(tr`, `) || tr`none`}`,
  ].join('\n');
}

/** Takes effect: replaces the configuration and registers the resources. Returns the number of this change. */
export function useSystem(
  db: DatabaseSync,
  c: SystemConfig,
  by: string,
  o?: { draft?: boolean; keepOff?: boolean },
): number {
  const change = createSystems(db).connect(c, by, o);
  new Grants(db, by).register(c.name, c.resources, c.sensitive ?? []);
  return change;
}

export const no = (text: string): PressResult => ({ ok: false, text });

/**
 * For someone clicking a configuration card: returns their number if they are an admin or clicked in the admin console
 * on this machine; otherwise returns what to answer (INV-12).
 */
export function pressedBy(db: DatabaseSync, by: Identity): string | PressResult {
  const who = `${by.channel}:${by.id}`;
  return new Grants(db, who).isAdmin(who) ? who : no(tr`Not applied: only admins can confirm this`);
}
