// Projects without a remote repository (D-87): each is the bare repository <dataDir>/local/<name>.git, which is also
// its own mirror, so no gc is done here either.
// Its name, purpose, creator, whether it was deleted and where it moved are in project.json inside the repository: the
// service and the admin console are two processes and both read it anew, and backups only need this one directory.
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Identity, LocalProjects, SessionRepo } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { readPrivateJson, writePrivateJson } from './files.ts';
import { Git, type GitOptions } from './git.ts';

/** The system they are registered under in the permissions: `local/<name>`. */
export const LOCAL = 'local';
/**
 * The address agents use, which does not change with the port; every turn, git's own rewriting rules replace it with
 * the address project-host.ts listens on this time.
 */
export const LOCAL_URL = 'team-harness://';
/**
 * The Harness repository can be kept on this machine too: it is the project with this name, created only by the setup
 * wizard, not placed in threads, and pushes need an admin's approval (local-harness.ts).
 */
export const HARNESS = 'harness';
export const LOCAL_HARNESS = `${LOCAL_URL}${HARNESS}`;
export const PROJECT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const DAY_MS = 24 * 3600_000;
/** How long it is kept after being deleted. */
export const KEPT_DAYS = 30;
/** Moving pushes the complete history. */
const MOVE_MS = 15 * 60_000;

export interface Project {
  name: string;
  about: string;
  by: Identity;
  /** In milliseconds. */
  at: number;
  /** When it was deleted, and whether it was sensitive then, which is restored too. */
  deleted?: { at: number; sensitive: boolean };
  /** Which repository it moved to; the old address leads there automatically. */
  moved?: { repo: string; url: string };
}

export class Projects implements LocalProjects {
  readonly #dataDir: string;
  readonly root: string;

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
    this.root = join(dataDir, 'local');
  }

  #dir = (name: string) => join(this.root, `${name}.git`);
  #file = (name: string) => join(this.#dir(name), 'project.json');
  #git = (name: string, remote: Pick<GitOptions, 'url' | 'header'> = { url: '', header: () => undefined }) =>
    new Git({ dir: this.#dir(name), dataDir: this.#dataDir, ...remote });

  get(name: string): Project | undefined {
    if (!PROJECT_NAME.test(name)) return undefined;
    return readPrivateJson(this.#file(name)) as Project | undefined;
  }

  list(): Project[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root).flatMap((d) => (d.endsWith('.git') ? (this.get(d.slice(0, -4)) ?? []) : []));
  }

  /** Can be cloned and pushed to now: neither deleted nor moved. */
  #live(name: string): Project | undefined {
    const p = this.get(name);
    return p && !p.deleted && !p.moved ? p : undefined;
  }

  /** As placed in a thread; the caller decides on dir. */
  repo(name: string): SessionRepo | undefined {
    // The Harness repository also has the notes of every group, and a thread that sees the mirror sees them all, so it
    // is not placed (INV-06).
    const p = name === HARNESS ? undefined : this.#live(name);
    return p && this.#repo(p);
  }

  #repo = ({ name, about }: Project): SessionRepo => ({
    ref: { system: LOCAL, name },
    ...{ dir: `projects/${name}`, url: `${LOCAL_URL}${name}`, mirror: this.#dir(name), about },
  });

  /** Returns undefined if the name is taken. */
  async create(o: { name: string; about: string; by: Identity }) {
    return o.name === HARNESS ? undefined : this.#make(o);
  }

  /** Creates the place for the Harness repository; one that was moved away earlier is used again. */
  async openHarness(by: Identity): Promise<void> {
    if (!this.get(HARNESS)) await this.#make({ name: HARNESS, about: tr`Team rules, skills and notes`, by });
    this.#update(HARNESS, ({ moved: _, ...p }) => p);
  }

  async #make({ name, about, by }: { name: string; about: string; by: Identity }) {
    if (!PROJECT_NAME.test(name))
      throw new Error(tr`The name can only have lowercase letters, digits and hyphens, with at most 40 characters.`);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    try {
      // Creating the directory claims the name: if two threads create it at once, only one succeeds.
      mkdirSync(this.#dir(name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
      throw e;
    }
    try {
      await this.#git(name).run(['symbolic-ref', 'HEAD', 'refs/heads/main']);
      const p: Project = { name, about, by, at: Date.now() };
      writePrivateJson(this.#file(name), p);
      return this.#repo(p);
    } catch (e) {
      this.discard(name);
      throw e;
    }
  }

  discard = (name: string) => rmSync(this.#dir(name), { recursive: true, force: true });

  /** If the pushed branch is not called main, make it the default branch, or clones in new threads would be empty. */
  async settle(name: string): Promise<void> {
    const git = this.#git(name);
    if (await git.text(['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')) return;
    const newest = ['for-each-ref', '--count=1', '--sort=-committerdate', '--format=%(refname)', 'refs/heads'];
    const branch = await git.text(newest);
    if (branch) await git.run(['symbolic-ref', 'HEAD', branch]);
  }

  #update(name: string, change: (p: Project) => Project) {
    const p = this.get(name);
    if (!p) throw new Error(tr`There is no such project.`);
    writePrivateJson(this.#file(name), change(p));
  }

  remove = (name: string, sensitive: boolean) =>
    this.#update(name, (p) => ({ ...p, deleted: { at: Date.now(), sensitive } }));

  restore = (name: string) => this.#update(name, ({ deleted: _, ...p }) => p);

  /** Really deletes those that were deleted 30 days ago and returns their names. */
  purge(now = Date.now()): string[] {
    const old = this.list().filter((p) => p.deleted && now - p.deleted.at > KEPT_DAYS * DAY_MS);
    for (const { name } of old) this.discard(name);
    return old.map((p) => p.name);
  }

  /** How many bytes it takes. */
  async size(name: string): Promise<number> {
    const text = await this.#git(name).text(['count-objects', '-v']);
    const of = (key: string) => Number(new RegExp(`^${key}: (\\d+)$`, 'm').exec(text)?.[1] ?? 0);
    return (of('size') + of('size-pack')) * 1024;
  }

  /** The code on the default branch as a zip file; undefined if there are no commits yet. */
  async archive(name: string): Promise<Buffer | undefined> {
    const git = this.#git(name);
    if (!(await git.text(['rev-parse', '--verify', '-q', 'HEAD']).catch(() => ''))) return undefined;
    return git.run(['archive', '--format=zip', `--prefix=${name}/`, 'HEAD']);
  }

  /** Pushes the whole history to an empty repository, after which the old address leads there. */
  async move(name: string, to: { repo: string; url: string; header?: [string, string] }): Promise<void> {
    if (!this.#live(name)) throw new Error(tr`This project does not exist, was deleted or has moved.`);
    const git = this.#git(name, { url: to.url, header: () => to.header });
    if (await git.text(['ls-remote', to.url]))
      throw new Error(tr`${to.repo} already has content; choose an empty repository.`);
    const all = ['refs/heads/*:refs/heads/*', 'refs/tags/*:refs/tags/*'];
    const push = (refs: string[]) => git.run(['push', '-q', to.url, ...refs], { timeoutMs: MOVE_MS });
    const empty = !(await git.text(['for-each-ref', '--count=1']));
    if (!empty) {
      await this.settle(name);
      const head = await git.text(['symbolic-ref', 'HEAD']);
      // Platforms take the first branch pushed as the default branch.
      await push([`${head}:${head}`]);
      await push(all);
    }
    this.#update(name, (p) => ({ ...p, moved: { repo: to.repo, url: to.url } }));
    // Adds what someone happened to push meanwhile; from now on new pushes go straight to the new repository.
    if (!empty) await push(all).catch(() => {});
  }
}
