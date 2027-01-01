// Mirrors of business repositories (D-05, D-60, D-127): the service keeps a bare repository of each and updates it
// after someone used it; sessions search it and make shared clones of it.
// Only the service writes them; a session sees just those of its group, read-only. No gc is done (git.ts), or
// repositories in sessions would lose objects.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoShelf, ResourceRef, SessionRepo } from '../contracts/index.ts';
import { Git } from './git.ts';
import { LOCAL, type Projects } from './projects.ts';

export interface ShelfOptions {
  dataDir: string;
  /**
   * Gives the address and authorization header if this resource is a git repository, undefined if not (answered by the
   * gateway from the connection settings).
   */
  source: (ref: ResourceRef) => Promise<{ url: string; header?: [string, string] } | undefined>;
  /** Projects without a remote: the bare repository is on this machine and needs no fetching. */
  projects: Projects;
}

const PARALLEL = 6;
/** In the mirror, so sessions can read it too: when it was last updated (contracts/repos.ts). */
const LAST_SYNC = 'last-sync';

type Mirror = { ref: ResourceRef; dir: string; git: Git; url: string };

/**
 * Where it goes in the working directory: under projects/, named after the last segment of the repository; the full
 * name is used for duplicates, hidden names, or when it would clash with the repository list (place-repos.ts).
 * Duplicates ignore case, so that no two differ only in that. had: places given before; they stay the same and are not
 * given to others, since the repository may already be there.
 */
export function placesOf(refs: ResourceRef[], had: Pick<SessionRepo, 'ref' | 'dir'>[] = []): string[] {
  const short = refs.map((r) => r.name.split('/').at(-1) as string);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return refs.map((r, i) => {
    const before = had.find((h) => h.ref.system === r.system && h.ref.name === r.name);
    if (before) return before.dir;
    const s = short[i] as string;
    const clash =
      short.filter((x) => same(x, s)).length > 1 ||
      had.some((h) => same(h.dir, `projects/${s}`)) ||
      /^(?:\.|readme\.md$)/i.test(s);
    return `projects/${clash ? `${r.system}-${r.name.replaceAll('/', '-')}` : s}`;
  });
}

async function update(m: Mirror) {
  if (!(await m.git.text(['for-each-ref', '--count=1']))) {
    // The name of the default branch is only asked the first time; if it is renamed later, clones merely start on the
    // wrong branch and still work.
    const head = await m.git.text(['ls-remote', '--symref', m.url, 'HEAD']);
    const name = /^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(head)?.[1];
    if (name) await m.git.run(['symbolic-ref', 'HEAD', name]);
  }
  const refs = ['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'];
  // The time before asking: what is pushed meanwhile may be missing.
  const at = Math.floor(Date.now() / 1000);
  await m.git.run(['fetch', '-q', '--prune', '--no-write-fetch-head', m.url, ...refs]);
  writeFileSync(join(m.dir, LAST_SYNC), `${at}\n`);
}

export interface SyncedShelf extends RepoShelf {
  /**
   * Updates the mirrors that exist among these resources; those nobody has used yet are not fetched. Returns those that
   * failed.
   */
  sync(refs: ResourceRef[]): Promise<ResourceRef[]>;
  /** When its mirror was last updated, in milliseconds: 0 if that is not known, undefined if there is no mirror. */
  syncedAt(ref: ResourceRef): number | undefined;
}

/**
 * gitLogin: those without a credential are fetched with this machine's own git login (direct bots, D-86). There is a
 * single mirror shared by all bots.
 */
export function createRepoShelves(o: ShelfOptions): (gitLogin: boolean) => SyncedShelf {
  /**
   * Mirrors being updated: threads starting at the same time share one update, so that two gits never write the same
   * repository at once.
   */
  const busy = new Map<string, Promise<boolean>>();
  /** Whether each mirror has something to use, as far as is known. */
  const usable = new Map<string, boolean>();
  /** Mirrors whose last update failed. */
  const behind = new Set<string>();

  const refresh = (m: Mirror): Promise<boolean> => {
    const running = busy.get(m.dir);
    if (running) return running;
    const p = update(m)
      .then(() => {
        behind.delete(m.dir);
        return true;
      })
      // If the latest cannot be fetched, the previous copy here is used.
      .catch(() => {
        behind.add(m.dir);
        return filled(m);
      })
      .then((ok) => {
        usable.set(m.dir, ok);
        return ok;
      })
      .finally(() => busy.delete(m.dir));
    busy.set(m.dir, p);
    return p;
  };

  /** Fetches only what was never fetched, and does not try again in every turn if that failed. */
  const present = async (m: Mirror): Promise<boolean> => {
    const known = usable.get(m.dir);
    if (known !== undefined) return known;
    if (!existsSync(join(m.dir, 'HEAD')) || !(await filled(m))) return refresh(m);
    usable.set(m.dir, true);
    return true;
  };

  const dirOf = (ref: ResourceRef) => join(o.dataDir, 'mirrors', ref.system, `${ref.name}.git`);
  const syncedAt = (ref: ResourceRef) => {
    if (!existsSync(join(dirOf(ref), 'HEAD'))) return undefined;
    try {
      return Number(readFileSync(join(dirOf(ref), LAST_SYNC), 'utf8')) * 1000 || 0;
    } catch {
      return 0;
    }
  };

  return (gitLogin) => {
    const mirrorsOf = async (refs: ResourceRef[]): Promise<Mirror[]> => {
      const found = await Promise.all(refs.map(async (ref) => ({ ref, s: await o.source(ref) })));
      return found.flatMap(({ ref, s }) => {
        if (!s) return [];
        const dir = dirOf(ref);
        const machine = gitLogin && !s.header;
        const git = new Git({ dir, dataDir: o.dataDir, url: s.url, header: () => s.header, machine });
        return [{ ref, dir, url: s.url, git }];
      });
    };
    const shelve = async (refs: ResourceRef[], had: SessionRepo[], ready: (m: Mirror) => Promise<boolean>) => {
      const local = refs.flatMap((r) => (r.system === LOCAL ? (o.projects.repo(r.name) ?? []) : []));
      const mirrors = await mirrorsOf(refs.filter((r) => r.system !== LOCAL));
      const ok = await inTurn(mirrors, ready);
      const repos = [
        ...local,
        ...mirrors.filter((_, i) => ok[i]).map((m) => ({ ref: m.ref, url: m.url, mirror: m.dir })),
      ];
      const places = placesOf(
        repos.map((r) => r.ref),
        had,
      );
      return {
        repos: repos.map((r, i): SessionRepo => ({ ...r, dir: places[i] as string })),
        failed: mirrors.filter((_, i) => !ok[i]).map((m) => m.ref),
      };
    };
    return {
      prepare: (refs) => shelve(refs, [], refresh),
      list: (refs, had) => shelve(refs, had, present),
      async sync(refs) {
        const mirrors = await mirrorsOf(refs.filter((r) => syncedAt(r) !== undefined));
        await inTurn(mirrors, refresh);
        return mirrors.filter((m) => behind.has(m.dir)).map((m) => m.ref);
      },
      syncedAt,
    };
  };
}

const filled = async (m: Mirror) => (await m.git.text(['for-each-ref', '--count=1']).catch(() => '')) !== '';

/** At most PARALLEL at a time; results in the order given. */
async function inTurn<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  const queue = [...items.entries()];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) out[next[0]] = await work(next[1]);
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}
