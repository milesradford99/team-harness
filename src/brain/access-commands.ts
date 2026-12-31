// Commands on the machine that change lasting access and the configuration of connected systems (D-60). Only usable by
// those who can log in to this machine and read and write the data directory (INV-12).
// They work while the service is running, and changes take effect at once.
import { anySandboxed, readSettings } from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { Grants, type Verb } from '../policy/index.ts';
import { type AccessFlags, connect } from './connect.ts';
import { cliUser, type State } from './state.ts';

/**
 * With only direct-mode bots, groups need not be enabled and writing needs no permission; changing those has no effect,
 * so it is better to say so. Connecting systems and which groups can see sensitive resources work the same as in
 * sandbox mode (D-86).
 */
function needLimits({ dataDir }: State, [command, , verb]: string[]) {
  const shared = command === 'admin' || command === 'connect' || verb === 'read';
  const settings = readSettings(dataDir);
  if (shared || !settings || anySandboxed(settings)) return;
  throw new Error(
    tr`In direct mode, groups need not be enabled and write access need not be granted. Use team-harness admin add <member> to manage authorized members.`,
  );
}

/** Returns undefined if it is none of these commands or arguments are missing. */
export async function accessCommand(state: State, words: string[], f: AccessFlags): Promise<string | undefined> {
  const by = cliUser();
  const grants = new Grants(state.db, by);
  const [command, ...rest] = words;
  needLimits(state, words);
  const [a, b, c] = rest;
  const days = f.days === undefined ? undefined : Number(f.days);
  if (days !== undefined && !(days > 0))
    throw new Error(tr`--days must be a positive whole number, for example --days 30.`);
  if (command === 'admin' && !a) return grants.admins().join('\n') || tr`No admins are set.`;
  if (command === 'admin' && b && (a === 'add' || a === 'remove')) return grants.setAdmin(b, a === 'add');
  if (command === 'connect') return connect(state, grants, by, a, f);
  if (command === 'open' && a) return grants.open(a);
  if (command === 'why' && a) return grants.why(a).join('\n');
  if (command === 'grant' && a && b && c) return grants.grant(a, b as Verb, c, days);
  if (command === 'revoke' && a && b && c) return grants.revoke(a, b as Verb, c);
  return undefined;
}
