// Fixes in one go everything the self-check finds that the program can fix itself (D-82). How to fix it is in the
// result of the check (config/checks.ts), and config/repair.ts does it.
import {
  type Access,
  type Check,
  commandOf,
  everyBot,
  mergeInstalls,
  npmInstall,
  type Repair,
  type RepairOptions,
  repair,
  repairable,
  rootAccess,
  type Settings,
  scriptInstall,
} from '../config/index.ts';
import { type AgentName, type AgentProblem, checkAgent } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { shortClock } from '../session/index.ts';
import { checkBasics } from './doctor.ts';
import { checkSnapshotSupport } from './environment.ts';

/** What is wrong and what to do about it, in one text. */
export const reasonOf = ({ text, fix }: Pick<Check, 'text' | 'fix'>) => (fix ? tr`${text}. ${fix}` : text);

/**
 * Whether this machine meets the requirements: the first step of the setup wizard, the overview and doctor --fix all
 * look at this.
 */
export const checkComputer = (dataDir: string, sandboxed: boolean): Check[] => [
  ...checkBasics(dataDir, sandboxed),
  ...checkSnapshotSupport(sandboxed),
];

/**
 * What can be fixed; if two checks have the same cause it is fixed once, and packages to install are combined into one
 * installation.
 */
export const repairsIn = (list: Check[]): Repair[] =>
  mergeInstalls([...new Map(list.flatMap((c) => (c.repair ? [[c.repair.script, c.repair] as const] : []))).values()]);

/** The agent on the machine does not work: if installing it helps, adds how to install it. */
export function agentCheck({ text, fix, install, spent }: AgentProblem): Check {
  if (spent) {
    const when = spent.resetsAt ? tr`, resets at ${shortClock(spent.resetsAt)}` : '';
    return {
      level: 'fail',
      text: `${spent.said}${when}`,
      fix: tr`Wait for the quota to reset, or use another account`,
    };
  }
  if (install) {
    const { name } = install;
    const how = 'spec' in install ? npmInstall(name, install.spec) : scriptInstall(name, install.script);
    return repairable('fail', text, how);
  }
  return { level: 'fail', text, ...(fix ? { fix } : {}) };
}

/** It is about to be run: installs it first if it is missing, and throws the reason if it cannot be installed. */
export async function needAgent(name: AgentName): Promise<void> {
  const look = async () => {
    const r = await checkAgent(name, false);
    return 'version' in r ? [] : [agentCheck(r)];
  };
  const [bad] = await settled(look);
  if (bad) throw new Error(reasonOf(bad));
}

/**
 * The chosen agent is missing or has the wrong version, and installing it would help. The one that comes with the
 * program needs no check.
 */
export async function checkPrograms(settings: Settings | undefined): Promise<Check[]> {
  const own = settings ? everyBot(settings).map((b) => b.settings) : [];
  const agents = own.map((s) => {
    const agent = s.agent ?? 'claude-code';
    return agent !== 'claude-code' || (s.direct && !s.direct.account) ? agent : undefined;
  });
  const found = await Promise.all([...new Set(agents)].map((a) => a && checkAgent(a, false)));
  return found.flatMap((r) => (r && 'install' in r ? [agentCheck(r)] : []));
}

/**
 * Some problems only show once the previous one is fixed, so it checks again after each repair, and gives up after this
 * many rounds.
 */
const ROUNDS = 3;

export interface Fixing {
  /** What problems there are now. */
  look: () => Check[] | Promise<Check[]>;
  say: RepairOptions['say'];
  /** With a desktop, uses the system's password dialog instead of the terminal. */
  dialog: boolean;
  /** Without disturbing anyone: what needs a password is left. */
  quiet?: boolean;
}

/** Keeps going until nothing more can be fixed and returns what was fixed. Throws the reason if something fails. */
export async function fixAll({ look, say, dialog, quiet }: Fixing): Promise<string[]> {
  const done: string[] = [];
  let tried = new Set<string>();
  for (let i = 0; i < ROUNDS; i++) {
    let need = repairsIn(await look()).filter((r) => !tried.has(r.script));
    let access: Access = 'none';
    if (need.some((r) => r.root)) access = rootAccess({ dialog });
    // Without disturbing anyone, a password dialog never appears: what may work without root is tried, and left if it
    // does not.
    if (quiet && access !== 'free') {
      access = 'none';
      need = need.filter((r) => !r.root || r.first);
    }
    if (!need.length) break;
    tried = new Set([...tried, ...need.map((r) => r.script)]);
    await repair(need, { access, say });
    done.push(...need.map((r) => r.what));
  }
  const left = repairsIn(await look()).filter((r) => tried.has(r.script));
  if (left.length) {
    throw new Error(
      tr`This was done, but the problem remains: ${left.map((r) => r.what).join(tr`, `)}. Check it by hand: ${commandOf(left)}`,
    );
  }
  return done;
}

/**
 * The verification failed for something that can be fixed without administrator rights (such as an agent that is not
 * installed): fixes it and verifies once more. If that fails, the original result is reported.
 */
export async function settled(check: () => Promise<Check[]>): Promise<Check[]> {
  const first = await check();
  const need = repairsIn(first.filter((c) => c.level === 'fail')).filter((r) => !r.root);
  if (!need.length) return first;
  try {
    await repair(need, { access: 'none', say: () => {} });
  } catch (e) {
    return first.map((c) => (c.repair ? { ...c, text: tr`${c.text}. ${(e as Error).message}` } : c));
  }
  return check();
}
