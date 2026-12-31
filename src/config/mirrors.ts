// Mirrors of business repositories (D-05, D-60): the service keeps a bare repository of each, fetches the latest when a
// thread starts, and sessions make shared clones of it.
// Only the service writes them; a session sees just those of its group, read-only. No gc is done (git.ts), or
// repositories in sessions would lose objects.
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

type Mirror = { ref: ResourceRef; dir: string; git: Git; url: string };

/**
 * Where it goes in the working directory: under projects/, named after the last segment of the repository; the full
 * name is used for duplicates, hidden names, or when it would clash with the repository list (place-repos.ts).
 * Duplicates ignore case, so that no two differ only in that.
 */
export function placesOf(refs: ResourceRef[]): string[] {
  const short = refs.map((r) => r.name.split('/').at(-1) as string);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return refs.map((r, i) => {
    const s = short[i] as string;
    const clash = short.filter((x) => same(x, s)).length > 1 || /^(?:\.|readme\.md$)/i.test(s);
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
  await m.git.run(['fetch', '-q', '--prune', '--no-write-fetch-head', m.url, ...refs]);
}

/**
 * gitLogin: those without a credential are fetched with this machine's own git login (direct bots, D-86). There is a
 * single mirror shared by all bots.
 */
export function createRepoShelves(o: ShelfOptions): (gitLogin: boolean) => RepoShelf {
  /**
   * Mirrors being updated: threads starting at the same time share one update, so that two gits never write the same
   * repository at once.
   */
  const busy = new Map<string, Promise<boolean>>();

  const refresh = (m: Mirror): Promise<boolean> => {
    const running = busy.get(m.dir);
    if (running) return running;
    const p = update(m)
      .then(() => true)
      // If the latest cannot be fetched, the previous copy here is used.
      .catch(async () => (await m.git.text(['for-each-ref', '--count=1']).catch(() => '')) !== '')
      .finally(() => busy.delete(m.dir));
    busy.set(m.dir, p);
    return p;
  };

  return (gitLogin) => ({
    async prepare(refs) {
      const local = refs.flatMap((r) => (r.system === LOCAL ? (o.projects.repo(r.name) ?? []) : []));
      const remote = refs.filter((r) => r.system !== LOCAL);
      const found = await Promise.all(remote.map(async (ref) => ({ ref, s: await o.source(ref) })));
      const mirrors = found.flatMap(({ ref, s }): Mirror[] => {
        if (!s) return [];
        const dir = join(o.dataDir, 'mirrors', ref.system, `${ref.name}.git`);
        const machine = gitLogin && !s.header;
        const git = new Git({ dir, dataDir: o.dataDir, url: s.url, header: () => s.header, machine });
        return [{ ref, dir, url: s.url, git }];
      });
      const ok = new Map<Mirror, boolean>();
      const queue = [...mirrors];
      const worker = async () => {
        for (let m = queue.shift(); m; m = queue.shift()) ok.set(m, await refresh(m));
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      const ready = mirrors.filter((m) => ok.get(m));
      const repos = [...local, ...ready.map((m) => ({ ref: m.ref, url: m.url, mirror: m.dir }))];
      const places = placesOf(repos.map((r) => r.ref));
      return {
        repos: repos.map((r, i): SessionRepo => ({ ...r, dir: places[i] as string })),
        failed: mirrors.filter((m) => !ok.get(m)).map((m) => m.ref),
      };
    },
  });
}
