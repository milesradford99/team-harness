// The team's shared snapshots (D-75): installs a whole system from scratch in the background following env/setup.sh of
// the Harness repository, switches to it only once it is complete, and keeps the previous one if that fails. New
// threads use the newest; a thread that has started keeps the one it started with; an old snapshot is deleted as soon
// as no thread uses it.
import { execFile, fork, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tr } from '../lang/index.ts';
import { removeTree } from './recycle.ts';
import { AS_ROOT, type BuildRequest, ENV_FILE, FINISH, ORIGIN, PREPARE } from './snapshot-scripts.ts';
import { onPath } from './toolchains.ts';

const BUILDER = fileURLToPath(new URL('./snapshot-build.ts', import.meta.url));
/** Even if the script has not changed, install again after this long to get security updates. */
const REBUILD_MS = 7 * 24 * 3600_000;
/**
 * Try a failed script again after this long, since it may only have been the network. A changed script is tried at
 * once.
 */
const RETRY_MS = 3600_000;

/** Kept in <dataDir>/env/state.json, so it survives a restart. */
interface SnapshotState {
  current?: { id: string; script: string; builtAt: number };
  /**
   * platform stands for the platform's own steps at that time: after an update of the program, an earlier failure says
   * nothing about the present.
   */
  failed?: { script: string; at: number; why: string; platform?: string };
  /** Being built, and by which process. */
  building?: { at: number; pid: number };
}

export interface SnapshotOptions {
  dataDir: string;
  log: (msg: string, level?: 'warn' | 'info') => void;
  /** The outbound proxy; only given if the machine can only get online through one. */
  parentProxy?: string;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** If the script or the platform's own steps change, install again. */
export const snapshotKey = (script: string) =>
  hash([script, PREPARE, FINISH, ORIGIN?.base.sha256, ORIGIN?.node.sha256].join('\0'));

const PLATFORM = snapshotKey('');

/** The commands needed to install snapshots that this machine lacks. */
export const snapshotMissing = () => ['newuidmap', 'unshare', 'bwrap', 'tar'].filter((p) => !onPath(p));

/** Why this machine cannot install snapshots; undefined if it can. */
export function snapshotProblem(): string | undefined {
  if (!ORIGIN) return tr`Unsupported processor architecture ${process.arch}`;
  const missing = snapshotMissing();
  if (missing.length) return tr`${missing.join(tr`, `)} is missing`;
  // Checking that the commands exist is not enough: when Ubuntu restricts this with AppArmor, the namespace can still
  // be created but has no privileges inside. Without assigned subuids it fails here too. So go in layer by layer as a
  // build does, and do something at the innermost level that needs privileges.
  const inside = ['bwrap', '--ro-bind', '/', '/', '--cap-add', 'ALL', 'unshare', '--mount', 'true'];
  const r = spawnSync('unshare', [...AS_ROOT, ...inside], { encoding: 'utf8', timeout: 10_000 });
  if (r.status === 0) return undefined;
  return tr`The system does not let ordinary users use user namespaces (${r.stderr?.trim() || r.error?.message || tr`exit code ${String(r.status)}`})`;
}

const stateFile = (dataDir: string) => join(dataDir, 'env', 'state.json');
/**
 * Only returns what still holds: a build whose process is gone, or a failure followed by a program update or about to
 * be retried, does not count.
 */
export function snapshotState(dataDir: string): SnapshotState {
  let state: SnapshotState;
  try {
    state = JSON.parse(readFileSync(stateFile(dataDir), 'utf8'));
  } catch {
    return {};
  }
  const { current, failed, building } = state;
  return {
    ...(current ? { current } : {}),
    ...(failed?.platform === PLATFORM && !existsSync(retryFile(dataDir)) ? { failed } : {}),
    ...(building && running(building.pid) ? { building } : {}),
  };
}
function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Try again now instead of in an hour: the service is another process and retries when it sees this file. */
const retryFile = (dataDir: string) => join(dataDir, 'env', 'retry');
export function retrySnapshot(dataDir: string) {
  mkdirSync(join(dataDir, 'env'), { recursive: true });
  writeFileSync(retryFile(dataDir), '');
}

export class Snapshots {
  readonly #o: SnapshotOptions;
  readonly #dir: string;
  #state: SnapshotState;
  #building: Promise<void> | undefined;
  /**
   * Why this machine cannot install one. That is not the script's fault, so it is not recorded as a failed build but
   * checked every time, and installation starts as soon as it is fixed.
   */
  #blocked: string | undefined;

  constructor(o: SnapshotOptions) {
    this.#o = o;
    this.#dir = join(o.dataDir, 'env');
    const { building: _, ...state } = snapshotState(o.dataDir);
    this.#state = state;
  }

  /** The directory of a snapshot; undefined if it was deleted. */
  dir(id: string): string | undefined {
    const dir = join(this.#dir, id);
    return /^[a-z0-9]+$/.test(id) && existsSync(dir) ? dir : undefined;
  }

  /** Which one new threads use; undefined until one is ready, and then the machine's own environment is used. */
  get current(): string | undefined {
    const id = this.#state.current?.id;
    return id && this.dir(id) ? id : undefined;
  }

  /**
   * The team's current script. If it changed or is due, install again in the background; without a script, no snapshot
   * is used. Returns the build in progress.
   */
  want(script: string | undefined): Promise<void> | undefined {
    if (this.#building) return this.#building;
    if (!script?.trim()) {
      if (this.#state.current || this.#state.failed) this.#save({});
      return undefined;
    }
    const key = snapshotKey(script);
    if (existsSync(retryFile(this.#o.dataDir))) {
      rmSync(retryFile(this.#o.dataDir), { force: true });
      const { current } = this.#state;
      this.#save(current ? { current } : {});
    }
    const { current, failed } = this.#state;
    if (failed?.script === key && Date.now() - failed.at < RETRY_MS) return undefined;
    if (current?.script === key && this.current && Date.now() - current.builtAt < REBUILD_MS) return undefined;
    if (this.#cannotBuild()) return undefined;
    this.#building = this.#build(key, script).finally(() => {
      this.#building = undefined;
    });
    return this.#building;
  }

  #cannotBuild(): boolean {
    const why = snapshotProblem();
    if (why && why !== this.#blocked)
      this.#o.log(
        tr`Cannot build the shared environment: ${why}. Run team-harness doctor to see how to fix it; the build then starts automatically.`,
      );
    this.#blocked = why;
    return why !== undefined;
  }

  #save(state: SnapshotState) {
    this.#state = state;
    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(`${stateFile(this.#o.dataDir)}.new`, JSON.stringify(state));
    renameSync(`${stateFile(this.#o.dataDir)}.new`, stateFile(this.#o.dataDir));
  }

  async #build(script: string, text: string) {
    const { log, parentProxy } = this.#o;
    const { current } = this.#state;
    const into = join(this.#dir, 'new');
    try {
      if (!ORIGIN) throw new Error(tr`There is no base system for this processor architecture.`);
      this.#save({ ...(current ? { current } : {}), building: { at: Date.now(), pid: process.pid } });
      await this.#remove('new');
      log(tr`Building the shared environment.`, 'info');
      const why = await this.#run({
        into,
        cache: this.#dir,
        origin: ORIGIN,
        prepare: PREPARE,
        script: text,
        ...(parentProxy ? { parentProxy } : {}),
      });
      if (why) throw new Error(why);
      const id = Date.now().toString(36);
      renameSync(into, join(this.#dir, id));
      if (current) await this.#share(current.id, id);
      this.#save({ current: { id, script, builtAt: Date.now() } });
      log(tr`The shared environment has been updated. New threads will use it.`, 'info');
    } catch (e) {
      const why = (e as Error).message;
      this.#save({ ...(current ? { current } : {}), failed: { script, at: Date.now(), why, platform: PLATFORM } });
      log(
        current
          ? tr`Cannot build the shared environment, so the previous one stays in use: ${why}`
          : tr`Cannot build the shared environment: ${why}`,
      );
      await this.#remove('new').catch(() => {});
    }
    await this.#prune().catch((e: Error) => log(tr`Cannot clean up old shared environments: ${e.message}`));
  }

  /** Returns the reason for the failure: the last few lines of the log. */
  #run(req: BuildRequest): Promise<string | undefined> {
    const file = join(this.#dir, 'build.log');
    const fd = openSync(file, 'w');
    const child = fork(BUILDER, [], { stdio: ['ignore', fd, fd, 'ipc'], execArgv: [] });
    closeSync(fd);
    child.send(req);
    return new Promise((resolve) => {
      child.on('error', (e) => resolve(e.message));
      child.on('exit', (code) => {
        if (code === 0) return resolve(undefined);
        const tail = readFileSync(file, 'utf8').trim().split('\n').slice(-3).join(tr`. `).slice(-300);
        resolve(tr`${tail} (full log: ${file})`);
      });
    });
  }

  /**
   * Identical files in the old and the new one are stored only once. Snapshots are read-only, so sharing files is safe;
   * without this command it is skipped and only takes more disk space.
   */
  async #share(old: string, id: string) {
    if (!onPath('hardlink')) return;
    await promisify(execFile)('hardlink', ['-q', join(this.#dir, old), join(this.#dir, id)]).catch(() => {});
  }

  /**
   * After threads are recycled, old snapshots nobody uses are deleted too. Not during a build, which cleans up by
   * itself at the end.
   */
  async tidy() {
    if (!this.#building && existsSync(this.#dir)) await this.#prune();
  }

  async #prune() {
    const sessions = join(this.#o.dataDir, 's');
    const used = new Set([this.#state.current?.id]);
    for (const s of existsSync(sessions) ? readdirSync(sessions) : []) used.add(pinnedIn(join(sessions, s)));
    const all = readdirSync(this.#dir, { withFileTypes: true }).filter((e) => e.isDirectory());
    for (const { name } of all) if (!used.has(name)) await this.#remove(name);
  }

  #remove = (name: string) => removeAsRoot(join(this.#dir, name));
}

/** An unfinished one has files that belong to other subuids, so delete it in the same kind of namespace. */
function removeAsRoot(dir: string): Promise<void> {
  if (!existsSync(dir)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const rm = spawn('unshare', [...AS_ROOT, 'rm', '-rf', dir], { stdio: 'ignore' });
    rm.on('error', reject);
    rm.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(tr`Cannot delete ${dir}`))));
  });
}

/** For uninstalling: deletes the whole data directory. Nothing may be using it any more. */
export async function removeDataDir(dataDir: string): Promise<void> {
  // Without the tools for namespaces nothing was ever built, and the ordinary way below is enough.
  await removeAsRoot(join(dataDir, 'env')).catch(() => {});
  const real = realpathSync(dataDir);
  await removeTree(real);
  // It may be a link to another disk.
  rmSync(dataDir, { force: true });
}

/** The environment variables of a login in the snapshot: the output of `env -0`. */
export function loginEnv(snapshot: string): Record<string, string> {
  const pairs = readFileSync(join(snapshot, ENV_FILE), 'utf8').split('\0').filter(Boolean);
  return Object.fromEntries(pairs.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

/** Which snapshot a session uses is noted in the session directory; the agent can neither see nor change this file. */
export function pinnedIn(sessionRoot: string): string | undefined {
  try {
    return readFileSync(join(sessionRoot, 'snapshot'), 'utf8');
  } catch {
    return undefined;
  }
}
export const pin = (sessionRoot: string, id: string) => writeFileSync(join(sessionRoot, 'snapshot'), id);
