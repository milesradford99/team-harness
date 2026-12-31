// Updates the mirrors of business repositories because someone used them (D-127): the `th-repo` command says which it
// used, and the service updates those afterwards, one after another. Nothing runs on a timer, so an idle service
// transfers nothing.
import type { SyncedShelf } from '../config/index.ts';
import type { Authorizer, ResourceRef } from '../contracts/index.ts';
import type { Systems } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { Caller, Reply } from '../tools/index.ts';
import { logTo } from './log.ts';

/** Using a repository again within this time does not update it again. */
const FRESH_MS = 5 * 60_000;
/** Any use also updates the other mirrors that are older than this, so each is updated at most once a day for that. */
const DAY_MS = 24 * 3_600_000;

const keyOf = (r: ResourceRef) => `${r.system}/${r.name}`;

/** Repositories registered one by one; those registered as a group (`shop/*`) cannot be listed. */
export const gitRepos = (systems: Pick<Systems, 'list'>): ResourceRef[] =>
  systems.list().flatMap(({ name: system, git, off, resources, sensitive = [] }) => {
    if (git === undefined || off) return [];
    return [...resources, ...sensitive].filter((r) => !r.endsWith('/*')).map((name) => ({ system, name }));
  });

export interface RepoSyncOptions {
  shelf: () => Pick<SyncedShelf, 'sync' | 'syncedAt'>;
  /** Everything registered; the shelf leaves out those nobody has used. */
  all: () => ResourceRef[];
  grounds: Authorizer['grounds'];
  now?: () => number;
}

export function createRepoSync({ shelf, all, grounds, now = Date.now }: RepoSyncOptions) {
  const log = logTo(tr`Repositories`);
  /** Those already reported: each is logged once until it works again. */
  const told = new Set<string>();
  /** The last attempt, so that one that cannot be fetched is not tried again by every command. */
  const tried = new Map<string, number>();
  const queue = new Map<string, ResourceRef>();
  let going = false;

  const update = async (refs: ResourceRef[]): Promise<ResourceRef[]> => {
    for (const r of refs) tried.set(keyOf(r), now());
    const failed = await shelf()
      .sync(refs)
      .catch(() => refs);
    const bad = new Set(failed.map(keyOf));
    const fresh = [...bad].filter((k) => !told.has(k));
    for (const k of refs.map(keyOf)) bad.has(k) ? told.add(k) : told.delete(k);
    if (fresh.length)
      log(tr`Cannot update these repositories, so the previous copy is used: ${fresh.join(tr`, `)}`, 'warn');
    return failed;
  };

  const drain = async () => {
    if (going) return;
    going = true;
    for (const [key, ref] of queue) {
      queue.delete(key);
      await update([ref]);
    }
    going = false;
  };

  const used = (refs: ResourceRef[]) => {
    const older = (ms: number) => (r: ResourceRef) => {
      const at = shelf().syncedAt(r);
      return at !== undefined && now() - Math.max(at, tried.get(keyOf(r)) ?? 0) >= ms;
    };
    for (const r of [...refs.filter(older(FRESH_MS)), ...all().filter(older(DAY_MS))]) queue.set(keyOf(r), r);
    void drain();
  };

  return {
    /**
     * What `th-repo` sends: `used` or `sync`, then `system/name` of each. Only registered repositories this turn's
     * group can read count, whatever the request says (INV-04). `sync` waits, and always asks the remote.
     */
    async answer(who: Caller, [how, ...names]: string[]): Promise<Reply> {
      const asked = new Set(names);
      const refs = all().filter((r) => asked.has(keyOf(r)) && grounds(who, r, 'read'));
      if (how === 'used') {
        used(refs);
        return { ok: true, text: '' };
      }
      if (how !== 'sync' || !refs.length) return { ok: false, text: tr`There is no repository to update` };
      const failed = (await update(refs)).map((r) => r.name);
      return failed.length
        ? { ok: false, text: tr`Could not update ${failed.join(tr`, `)}; the previous copy is still there` }
        : { ok: true, text: tr`Synced ${refs.map((r) => r.name).join(tr`, `)}` };
    },
    /** What is still waiting is dropped. */
    stop: () => queue.clear(),
  };
}
