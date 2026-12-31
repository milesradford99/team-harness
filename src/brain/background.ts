// How background tasks are wired up (D-102): whether this machine can run them, which private address to use in links,
// and stopping them all before the service is removed.
import { insideAddresses, outside, ownAddresses } from '../computers/index.ts';
import { anyDirect, type Check, type Settings } from '../config/index.ts';
import type { BackgroundJobs } from '../contracts/index.ts';
import { backgroundProblem, openBackground, stopBackground } from '../executor/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { State } from './state.ts';

/** Addresses an admin chose come first: a machine with containers has networks nobody else can reach. */
export const addresses = ({ taskPage, computers }: Settings) => {
  const here = insideAddresses();
  const chosen = here.filter((a) => a === taskPage?.listen || a === computers?.listen);
  return [...new Set([...chosen, ...here])];
};

/** Missing if it cannot be used; the agent then does not have these tools either. */
export async function background({ dataDir }: State, settings: () => Settings): Promise<BackgroundJobs | undefined> {
  const problem = await backgroundProblem();
  if (!problem) {
    const reach = () => {
      const seen = addresses(settings());
      // In a virtual machine, whoever answers on its own address is forwarded from the computer outside (D-122).
      return outside() ? { probe: ownAddresses(), show: seen[0] } : { probe: seen };
    };
    return openBackground(dataDir, reach);
  }
  console.warn(tr`[Background tasks] Not available: ${problem}`);
  return undefined;
}

/**
 * Stop the service first, then these, or the service takes it for a crash and wakes the tasks. Returns a sentence for
 * people, empty if there were none.
 */
export async function clearBackground(dataDir: string): Promise<string> {
  const n = await stopBackground(dataDir);
  return n ? tr`Stopped ${n} background ${plural(n, 'task')}. ` : '';
}

/** Self-check: only relevant for direct-mode bots. */
export async function checkBackground(settings: Settings): Promise<Check[]> {
  if (!anyDirect(settings)) return [];
  const problem = await backgroundProblem();
  if (!problem) return [{ level: 'ok', text: tr`Background tasks can run` }];
  const fix = tr`Needs Linux with systemd user services. Ignore this if you do not use background tasks`;
  return [
    {
      level: 'warn',
      text: tr`The agent cannot run background tasks (long commands and web services): ${problem}`,
      fix,
    },
  ];
}
