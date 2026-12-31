// Keeps the mirrors of business repositories up to date in the background (D-127), so that threads search and take out
// recent code without waiting for all of them to be fetched.
import type { SyncedShelf } from '../config/index.ts';
import type { ResourceRef } from '../contracts/index.ts';
import type { Systems } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { logTo } from './log.ts';

/** How old the code a search sees can be. A repository without changes only costs one question to its platform. */
const EVERY_MS = 5 * 60_000;

/** Repositories registered one by one; those registered as a group (`shop/*`) cannot be listed. */
export const gitRepos = (systems: Pick<Systems, 'list'>): ResourceRef[] =>
  systems.list().flatMap(({ name: system, git, off, resources, sensitive = [] }) => {
    if (git === undefined || off) return [];
    return [...resources, ...sensitive].filter((r) => !r.endsWith('/*')).map((name) => ({ system, name }));
  });

/** Runs once now and then regularly; a round that is still going is not started again. Returns how to stop. */
export function keepSynced(shelf: Pick<SyncedShelf, 'sync'>, refs: () => ResourceRef[], everyMs = EVERY_MS) {
  const log = logTo(tr`Repositories`);
  /** Those already reported: each is logged once until it works again. */
  let told = new Set<string>();
  let going = false;
  const round = async () => {
    if (going) return;
    going = true;
    try {
      const failed = (await shelf.sync(refs())).map((r) => `${r.system}/${r.name}`);
      const fresh = failed.filter((r) => !told.has(r));
      told = new Set(failed);
      if (fresh.length)
        log(tr`Cannot update these repositories, so the previous copy is used: ${fresh.join(tr`, `)}`, 'warn');
    } catch (e) {
      log(tr`Cannot update the repositories: ${(e as Error).message}`);
    } finally {
      going = false;
    }
  };
  void round();
  const timer = setInterval(() => void round(), everyMs).unref();
  return () => clearInterval(timer);
}
