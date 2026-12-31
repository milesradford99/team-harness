// Uninstalling on Linux (D-125): backs up first, then stops the service and deletes the data and the program. In the virtual
// machine of a Mac or Windows computer it is not used: only the program outside deletes that (D-122).
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { relative } from 'node:path';
import { removeInstalled, type Versions } from '../config/index.ts';
import { removeDataDir } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { clearBackground } from './background.ts';
import { saveBackup } from './backup.ts';
import type { State } from './state.ts';
import type { Runner } from './web/context.ts';

export interface Uninstalled {
  /** Where the backup is; missing if the data was kept. */
  backup?: string;
  /** What could not be deleted, with the reason. */
  left: string[];
}

export interface UninstallOptions {
  runner: Runner;
  /** The installed versions; missing when running from source, whose directory is not touched. */
  versions?: Versions | undefined;
  /** Also delete the data directory. */
  data: boolean;
  home?: string;
}

/** Throws while nothing has been deleted yet; after that it goes on to the end and says what is left. */
export async function uninstall(state: State, o: UninstallOptions): Promise<Uninstalled> {
  const { dataDir } = state;
  const { home = homedir() } = o;
  // With --data-dir it can be any directory.
  if (o.data && !relative(realpathSync(dataDir), realpathSync(home)).startsWith('..'))
    throw new Error(tr`The data directory ${dataDir} contains the home directory, so it cannot be deleted here.`);
  const release = o.versions?.lock();
  const left: string[] = [];
  const drop = async (path: string, remove: () => void | Promise<void>) => {
    try {
      await remove();
    } catch (e) {
      left.push(tr`${path} (${(e as Error).message})`);
    }
  };
  try {
    const backup = o.data ? await saveBackup(state, home) : undefined;
    o.runner.stop();
    await clearBackground(dataDir);
    if (o.data) await drop(dataDir, () => removeDataDir(dataDir));
    const root = o.versions?.root;
    if (root) await drop(root, () => removeInstalled(root));
    return { ...(backup ? { backup } : {}), left };
  } finally {
    release?.();
  }
}
