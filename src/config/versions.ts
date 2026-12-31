// The installed versions (D-76), under <install location>/lib/team-harness/: versions/<id>/ has one directory per
// version, and current points to the one in use.
// Installing a new one does not touch the old ones, so a running service is not affected, and rolling back just points
// current back.
// The layout of the directory is an agreement between old and new versions: the code of the old version installs the
// new one, so dist/brain/cli.js and npm run build must not change lightly.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  createReadStream,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { tr } from '../lang/index.ts';
import { exec } from './exec.ts';

/** The branch being tried out (D-94). */
export interface Trial {
  branch: string;
  pr?: number;
  /** The version from before the trial: ending the trial switches back to it, and it is kept throughout. */
  from: string;
}

export interface Version {
  /** The directory name, such as 0.1.0-1e59b2e. */
  id: string;
  /** The version in package.json. */
  version: string;
  /** Only if installed from git. */
  commit?: string;
  /** What this commit says and when it was made. */
  subject?: string;
  at?: string;
  installedAt: string;
  /** Only during a trial. */
  trial?: Trial;
}

const CLI = 'dist/brain/cli.js';
const ABOUT = 'version.json';
/** How many recently installed ones are kept besides the current one. */
const KEEP = 2;
/** Small files are not worth comparing. */
const BIG = 1024 * 1024;
const NPM_MS = 15 * 60_000;
const LOCK_MS = 30 * 60_000;

/** The version this code belongs to; not managed here when running from the source or installed as an npm package. */
const HERE = /^(.*)\/versions\/([^/]+)\/dist\/config\/versions\.js$/.exec(realpathSync(fileURLToPath(import.meta.url)));

/**
 * Whether the current Node satisfies the required version. Only knows the notation used in package.json: >=22.21 <23 ||
 * >=26; anything else does not block.
 */
export function nodeIsEnough(range: string | undefined, now = process.versions.node): boolean {
  const [a = 0, b = 0] = now.split('.').map(Number);
  const ways = (range ?? '').split('||').map((way) => /^\s*>=\s*(\d+)(?:\.(\d+))?(?:\s+<\s*(\d+))?/.exec(way));
  return ways.some((m) => {
    if (!m) return true;
    const [major, minor, below] = [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? Number.POSITIVE_INFINITY)];
    return a < below && (a > major || (a === major && b >= minor));
  });
}

const hashOf = async (file: string) => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
};

/**
 * Turns large files identical to those in other into hard links. Programs in the dependencies take hundreds of MB and
 * rarely change between versions.
 */
async function share(dir: string, other: string) {
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const mine = join(e.parentPath, e.name);
    const theirs = join(other, mine.slice(dir.length));
    const [a, b] = [statSync(mine), lstatSync(theirs, { throwIfNoEntry: false })];
    if (a.size < BIG || !b?.isFile() || b.size !== a.size || b.mode !== a.mode) continue;
    if ((await hashOf(mine)) !== (await hashOf(theirs))) continue;
    linkSync(theirs, `${mine}.same`);
    renameSync(`${mine}.same`, mine);
  }
}

export class Versions {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** Which installation the running code comes from. */
  static here(): Versions | undefined {
    return HERE ? new Versions(HERE[1] as string) : undefined;
  }

  static readonly running: string | undefined = HERE?.[2];

  #dir = (id: string) => join(this.root, 'versions', id);

  /** A copy of the source repository (source.ts). */
  get source(): string {
    return join(this.root, 'source.git');
  }

  /** New versions are installed here first and only renamed on success. */
  get staging(): string {
    return join(this.root, 'staging');
  }

  get current(): Version | undefined {
    try {
      return this.find(basename(readlinkSync(join(this.root, 'current'))));
    } catch {
      return undefined;
    }
  }

  find(id: string): Version | undefined {
    if (!/^[\w.+-]+$/.test(id) || !existsSync(join(this.#dir(id), ABOUT))) return undefined;
    return JSON.parse(readFileSync(join(this.#dir(id), ABOUT), 'utf8')) as Version;
  }

  /** Recently installed first. */
  list(): Version[] {
    const ids = existsSync(join(this.root, 'versions')) ? readdirSync(join(this.root, 'versions')) : [];
    return ids
      .flatMap((id) => this.find(id) ?? [])
      .sort((a, b) => Date.parse(b.installedAt) - Date.parse(a.installedAt));
  }

  /** The one normally used: the one from before the trial during a trial, the current one otherwise. */
  get home(): Version | undefined {
    const now = this.current;
    return (now?.trial && this.find(now.trial.from)) || now;
  }

  /** Switches to one on trial, or (without trial) to regular use. */
  label(id: string, trial?: Trial) {
    const v = this.find(id);
    if (!v) return;
    const { trial: _, ...rest } = v;
    const file = join(this.#dir(id), ABOUT);
    writeFileSync(`${file}.next`, JSON.stringify({ ...rest, ...(trial ? { trial } : {}) }, null, 2));
    renameSync(`${file}.next`, file);
  }

  /**
   * Which one a rollback goes to by default: during a trial the one from before it, otherwise the most recently
   * installed among those older than the current. Rolling back twice goes back one further.
   */
  before(): Version | undefined {
    const [now, home] = [this.current, this.home];
    if (home?.id !== now?.id) return home;
    const at = now?.installedAt;
    return at ? this.list().find((v) => Date.parse(v.installedAt) < Date.parse(at)) : undefined;
  }

  /**
   * The command of this version by its real path: the service uses it, so files do not change under it when switching
   * versions.
   */
  cli = (id: string) => join(realpathSync(this.#dir(id)), CLI);

  /** Which program outside this version understands (D-122), read without running it; none if it is from before that. */
  protocol(id: string): number | undefined {
    const file = join(this.#dir(id), 'dist/host/protocol.js');
    if (!existsSync(file)) return undefined;
    const found = /export const PROTOCOL = (\d+);/.exec(readFileSync(file, 'utf8'))?.[1];
    return found ? Number(found) : undefined;
  }

  /**
   * staging already has the source: installs dependencies, builds and tries it out, and only moves it to versions if
   * everything works. On failure the existing versions are not affected.
   */
  async add(v: Omit<Version, 'installedAt'>, signal?: AbortSignal): Promise<void> {
    const cwd = this.staging;
    const { NODE_ENV: _, ...own } = process.env;
    // npm and the scripts it runs use the current Node instead of another one that happens to come first in PATH.
    const env = { ...own, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter) };
    const npm = (...args: string[]) => exec('npm', args, { cwd, env, signal, timeoutMs: NPM_MS });
    await npm('ci', '--omit=dev', '--no-audit', '--no-fund');
    await npm('run', 'build');
    // Versions that cannot be switched back from are not installed: those from before this feature, or with a different
    // layout.
    if (!existsSync(join(cwd, 'dist/config/versions.js'))) {
      throw new Error(tr`Version ${v.id} does not support updating and rolling back, so it cannot be switched to.`);
    }
    chmodSync(join(cwd, CLI), 0o755);
    await exec(process.execPath, [join(cwd, CLI), '--version'], { cwd, env, signal });
    const old = this.current;
    if (old) await share(join(cwd, 'node_modules'), join(this.#dir(old.id), 'node_modules'));
    signal?.throwIfAborted();
    writeFileSync(join(cwd, ABOUT), JSON.stringify({ ...v, installedAt: new Date().toISOString() }, null, 2));
    mkdirSync(join(this.root, 'versions'), { recursive: true });
    rmSync(this.#dir(v.id), { recursive: true, force: true });
    renameSync(cwd, this.#dir(v.id));
  }

  /** Switches to this version. Renaming is atomic: current points to a complete version at any time. */
  use(id: string) {
    const next = join(this.root, 'current.next');
    rmSync(next, { force: true });
    symlinkSync(join('versions', id), next);
    renameSync(next, join(this.root, 'current'));
  }

  remove(id: string) {
    if (id !== this.current?.id) rmSync(this.#dir(id), { recursive: true, force: true });
  }

  /** Removes old ones, not counting the one from before the trial. busy says which are still in use. */
  prune(busy: (dir: string) => boolean = () => false) {
    const keep = [this.current?.id, this.home?.id];
    const others = this.list().filter((v) => !keep.includes(v.id));
    for (const v of others.slice(KEEP)) {
      if (v.id !== Versions.running && !busy(this.#dir(v.id))) this.remove(v.id);
    }
  }

  /**
   * Only one can switch versions at a time. Returns how to release it, which also cleans up anything half installed;
   * takes over if the process holding it is gone or has held it too long.
   */
  lock(): () => void {
    mkdirSync(this.root, { recursive: true });
    const file = join(this.root, 'update.lock');
    const holder = () => {
      try {
        const pid = Number(readFileSync(file, 'utf8'));
        process.kill(pid, 0);
        return Date.now() - statSync(file).mtimeMs < LOCK_MS ? pid : undefined;
      } catch {
        return undefined;
      }
    };
    const pid = existsSync(file) ? holder() : undefined;
    if (pid) throw new Error(tr`Another update or rollback is in progress (PID ${pid}); wait for it to finish.`);
    rmSync(file, { force: true });
    const fd = openSync(file, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return () => {
      rmSync(this.staging, { recursive: true, force: true });
      rmSync(file, { force: true });
    };
  }
}
