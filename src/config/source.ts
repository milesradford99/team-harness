// Where new versions come from (D-76). Currently git: installing records the origin of the source directory, and its
// default branch is followed from then on.
// Once it is published on npm, another implementation of Source is all that is needed.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import { exec } from './exec.ts';

export interface Change {
  commit: string;
  subject: string;
  at: string;
}

/** A commit that can be installed. */
export interface Release extends Change {
  id: string;
  version: string;
  /** The Node version required in package.json. */
  node?: string;
}

/** A branch not merged into the default branch yet, which can be tried out (D-94). */
export interface Branch extends Release {
  name: string;
  /** The pull request whose latest commit this is. */
  pr?: number;
  /** The pull request is still open. Not recognized if it has conflicts. */
  open?: boolean;
  /** How many changes it has more or fewer than the default branch. */
  ahead: number;
  behind: number;
}

export interface Latest extends Release {
  /** Newer than the current one. */
  newer: boolean;
  /** The commits it has that the current one lacks, newest first, at most MAX. */
  changes: Change[];
  /** How many there are in total; unknown without a common history. */
  total?: number;
  /**
   * The current one is not on this line (it was installed from another branch, for example), so switching loses the
   * changes only it has.
   */
  aside?: boolean;
}

export interface Source {
  /** The address for people to read, without credentials. */
  name: string;
  latest(current?: string): Promise<Latest>;
  /**
   * Branches that can be tried out, recently changed first. Compared with the default branch, so latest must be looked
   * up first.
   */
  branches(): Promise<Branch[]>;
  /** Puts the source code of this version into dir. */
  take(v: Release, dir: string): Promise<void>;
}

const MAX = 30;
const FETCH_MS = 120_000;
const FORMAT = '--format=%H%x00%s%x00%cI';

/**
 * Uses the git login that already works on this machine; fails right away instead of waiting when a password is wanted.
 */
const env = () => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  SSH_ASKPASS: 'false',
  SSH_ASKPASS_REQUIRE: 'force',
});
const git = (dir: string, ...args: string[]) => exec('git', ['-C', dir, ...args], { env: env(), timeoutMs: FETCH_MS });

const plain = (url: string) => url.replace(/^(\w+:\/\/)[^/@]*@/, '$1');

const parse = (text: string): Change[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [commit = '', subject = '', at = ''] = l.split('\0');
      return { commit, subject, at };
    });

export const idOf = (version: string, commit: string) => `${version}-${commit.slice(0, 7)}`;

/** The commit the source directory is at; missing if it is not a git repository. dirty: has uncommitted changes. */
export async function commitOf(tree: string): Promise<(Change & { dirty: boolean }) | undefined> {
  if (!existsSync(join(tree, '.git'))) return undefined;
  const [now] = parse(await git(tree, 'log', '-1', FORMAT));
  return now && { ...now, dirty: (await git(tree, 'status', '--porcelain')) !== '' };
}

/**
 * Called when installing: records where updates come from and the current commit, so that later changes can be listed.
 * Without an origin there are no updates.
 */
export async function rememberSource(repo: string, tree: string) {
  const url = await git(tree, 'remote', 'get-url', 'origin').catch(() => '');
  if (!url) return rmSync(repo, { recursive: true, force: true });
  if (!existsSync(join(repo, 'HEAD'))) {
    // The address may contain a token, just like the original in the source directory, so only its owner can read this.
    mkdirSync(repo, { recursive: true, mode: 0o700 });
    await git(repo, 'init', '-q', '--bare');
  }
  await git(repo, 'config', 'remote.origin.url', url);
  await git(repo, 'fetch', '-q', '--no-tags', '--update-shallow', tree, '+HEAD:refs/heads/installed');
}

export async function gitSource(repo: string): Promise<Source | undefined> {
  if (!existsSync(join(repo, 'HEAD'))) return undefined;
  const name = plain(await git(repo, 'config', 'remote.origin.url'));
  const is = (...args: string[]) =>
    git(repo, ...args).then(
      () => true,
      () => false,
    );
  const remote = (what: string, ...args: string[]) =>
    git(repo, ...args).catch((e: Error) => {
      throw new Error(tr`Cannot get ${what} from ${name}: ${plain(e.message)}`);
    });
  const releaseOf = async (top: Change): Promise<Release> => {
    const pkg = JSON.parse(await git(repo, 'show', `${top.commit}:package.json`));
    return {
      ...top,
      id: idOf(pkg.version, top.commit),
      version: String(pkg.version),
      ...(pkg.engines?.node ? { node: String(pkg.engines.node) } : {}),
    };
  };
  const count = async (range: string) => Number(await git(repo, 'rev-list', '--count', '--first-parent', range));
  // Titles of pull requests need the platform's API and a separate credential; everything else can be found with git:
  // the number is that of the pull request whose latest commit equals the branch's,
  // and open ones have the result of a trial merge (merge), which GitHub deletes after closing or merging (checked with
  // a real repository).
  const pulls = async () => {
    const prs = new Map<string, number>();
    const open = new Set<number>();
    for (const l of (await remote(tr`branches`, 'ls-remote', 'origin', 'refs/pull/*')).split('\n')) {
      const [, commit = '', n, kind] = /^(\w+)\trefs\/pull\/(\d+)\/(head|merge)$/.exec(l) ?? [];
      if (kind === 'merge') open.add(Number(n));
      else if (kind) prs.set(commit, Math.max(Number(n), prs.get(commit) ?? 0));
    }
    return { prs, open };
  };
  return {
    name,
    async latest(current) {
      await remote(tr`updates`, 'fetch', '-q', '--no-tags', 'origin', '+HEAD:refs/heads/latest');
      const [top] = parse(await git(repo, 'log', '-1', FORMAT, 'latest'));
      if (!top) throw new Error(tr`There are no commits in ${name}.`);
      const about = await releaseOf(top);
      if (!current || !(await is('cat-file', '-e', `${current}^{commit}`))) {
        return { ...about, newer: top.commit !== current, changes: [top], aside: true };
      }
      if (await is('merge-base', '--is-ancestor', 'latest', current)) {
        return { ...about, newer: false, changes: [], total: 0 };
      }
      const range = `${current}..latest`;
      const changes = parse(await git(repo, 'log', `-${MAX}`, FORMAT, '--first-parent', range));
      const total = await count(range);
      const aside = !(await is('merge-base', '--is-ancestor', current, 'latest'));
      return { ...about, newer: true, changes, total, ...(aside ? { aside } : {}) };
    },
    async branches() {
      await remote(tr`branches`, 'fetch', '-q', '--no-tags', '--prune', 'origin', '+refs/heads/*:refs/trial/*');
      const { prs, open } = await pulls();
      const format = '--format=%(objectname)%00%(contents:subject)%00%(committerdate:iso-strict)%00%(refname:lstrip=2)';
      const refs = ['for-each-ref', '--no-merged=latest', '--sort=-committerdate', format, 'refs/trial'];
      const found: Branch[] = [];
      for (const l of (await git(repo, ...refs)).split('\n').filter(Boolean)) {
        const [commit = '', subject = '', at = '', branch = ''] = l.split('\0');
        // From before updating and rolling back existed: once switched there is no way back, and the installation would
        // be refused at the end anyway.
        if (!(await is('cat-file', '-e', `${commit}:src/config/versions.ts`))) continue;
        const release = await releaseOf({ commit, subject, at }).catch(() => undefined);
        if (!release) continue;
        const [ahead, behind] = [await count(`latest..${commit}`), await count(`${commit}..latest`)];
        const pr = prs.get(commit);
        found.push({ ...release, name: branch, ahead, behind, ...(pr ? { pr, open: open.has(pr) } : {}) });
      }
      return found;
    },
    async take(v, dir) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const tar = join(repo, 'take.tar');
      await git(repo, 'archive', '-o', tar, v.commit);
      await exec('tar', ['-xf', tar, '-C', dir]);
      rmSync(tar);
    },
  };
}
