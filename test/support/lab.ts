// Common setup for scenario tests: checks the environment, runs the mock model, temporary directories and brain
// processes, and cleans them all up at the end; sets permissions the way users do.
// Access configurations use the built-in presets and the samples given to users, and permissions change through real
// `team-harness` commands, so a scenario fails when any of them breaks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { type Applied, readApplied } from '../../src/brain/index.ts';
import { Secrets } from '../../src/config/index.ts';
import { presetSystem, type SystemConfig } from '../../src/gateway/index.ts';
import type { LoginTokens } from '../../src/tools/index.ts';
import { BrainProcess, CLI, NODE_ARGS } from './brain.ts';
import type { MockForge } from './mock-forge.ts';
import { MockModel, type Step } from './mock-model.ts';
import { undocumented } from './prompt-doc.ts';

const BATCH = fileURLToPath(new URL('./access-batch.ts', import.meta.url));

/** Runs a command on the machine and returns what it printed; throws when it fails. input is piped to it. */
export function th(dataDir: string, words: string[], input = ''): string {
  const args = [...NODE_ARGS, CLI, ...words, '--data-dir', dataDir];
  return execFileSync(process.execPath, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

/**
 * Access configurations: the built-in preset for code platforms and the sample given to users for the log system, with
 * the mock systems' addresses, credential names and resources filled in.
 */
export function accessConfig(
  f: MockForge,
  o: { key: string; resources: string[]; sensitive?: string[]; name?: string },
): SystemConfig {
  const { key, resources, sensitive = [], name = f.kind } = o;
  if (f.kind !== 'logs') return { ...presetSystem(f.kind, { hosts: [f.host], key, resources, sensitive }), name };
  const sample = JSON.parse(readFileSync(new URL('../../docs/guides/access/logs.json', import.meta.url), 'utf8'));
  return { ...sample, name, hosts: [f.host], keys: { read: key }, resources, sensitive };
}

/** Records some credentials and leaves the other existing ones alone. */
export function writeSecrets(dataDir: string, keys: Record<string, string>) {
  const secrets = new Secrets(dataDir);
  for (const [name, value] of Object.entries(keys)) secrets.set({ name }, value);
}

/** Connects some systems, then runs commands that change permissions one by one (words separated by spaces). */
export function setupAccess(dataDir: string, systems: object[], commands: string[]) {
  const files = systems.map((s, i) => {
    const file = join(dataDir, `access-${i}.json`);
    writeFileSync(file, JSON.stringify(s));
    return file;
  });
  const list = [...files.map((f) => ['connect', f]), ...commands.map((c) => c.split(' '))];
  execFileSync(process.execPath, [...NODE_ARGS, BATCH, dataDir, JSON.stringify(list)], { stdio: 'pipe' });
  for (const f of files) rmSync(f);
}

/** Runs a command in the sandbox, then says the result as is. */
export const bash = (command: string, text = 'OUT<<{{result}}>>'): Step[] => [
  { tool: 'Bash', input: { command, description: 'x' } },
  { text },
];

/** Tools without sign-in authorization. */
export const NO_LOGINS: LoginTokens = {
  problem: () => undefined,
  token: () => Promise.reject(new Error('not signed in or authorized')),
};

type Store = { inMemory?: boolean; onDisk?: boolean };

/**
 * Where temporary directories go; by default they avoid the disk.
 * - Normally the signed-in user's own memory disk /run/user/<uid>, which the sandbox can see too. It is only a tenth of
 *   the memory and desktop programs use it, so filling it would affect them.
 *   The heaviest files together need 1.8 GB, so HOME is used when it is under 2.5 GB, has less than 1 GB free or does
 *   not exist.
 * - inMemory uses the much larger /dev/shm, which the sandbox cannot see, so it is only for scenarios that run no task
 *   in a sandbox.
 * - onDisk always uses HOME: for hard-linking files from the repository, and for checking isolation (real data is under
 *   HOME, and the rules by which the sandbox hides the home directory and /run can only be tested there).
 */
function storeRoot({ inMemory, onDisk }: Store): string {
  if (inMemory && existsSync('/dev/shm')) return '/dev/shm';
  const own = `/run/user/${process.getuid?.()}`;
  if (onDisk || !existsSync(own)) return homedir();
  const { blocks, bavail, bsize } = statfsSync(own);
  const gb = 2 ** 30 / bsize;
  return blocks >= 2.5 * gb && bavail >= gb ? own : homedir();
}

export class Lab {
  readonly #root: string;
  readonly scripts: Record<string, Step[]> = {};
  readonly mock: MockModel;
  modelUrl = '';
  /** The address for reaching the mock model directly from the sandbox (the reason is in src/gateway/relay.ts). */
  get modelUrlInside(): string {
    return this.modelUrl.replace('127.0.0.1', '0.0.0.0');
  }
  readonly #dirs: string[] = [];
  readonly #brains: BrainProcess[] = [];

  constructor(triggers: [RegExp, string][] = [], store: Store = {}) {
    this.#root = storeRoot(store);
    this.mock = new MockModel(this.scripts, triggers);
  }

  async start(...bins: string[]) {
    assert.notEqual(process.getuid?.(), 0, 'scenario tests cannot run as root: Claude Code refuses bypass under root');
    for (const bin of ['bwrap', 'socat', 'rg', ...bins]) {
      try {
        execFileSync('which', [bin], { stdio: 'ignore' });
      } catch {
        assert.fail(`${bin} is missing: sudo apt-get install -y bubblewrap socat ripgrep git openssl curl python3`);
      }
    }
    this.modelUrl = await this.mock.start();
  }

  /**
   * An empty directory. The brain's data directory cannot be under /tmp or have too long a path (src/brain/state.ts);
   * storeRoot decides where it goes, and onDisk applies only to this one.
   */
  dir(prefix: string, { onDisk = false } = {}): string {
    const base = join(onDisk ? homedir() : this.#root, '.th-test');
    mkdirSync(base, { recursive: true });
    const d = mkdtempSync(join(base, prefix));
    this.#dirs.push(d);
    return d;
  }

  brain(o: Omit<Parameters<typeof BrainProcess.start>[0], 'modelUrl'>): BrainProcess {
    return this.adopt(BrainProcess.start({ ...o, modelUrl: this.modelUrl }));
  }

  /** Brains started elsewhere are cleaned up here too. */
  adopt(b: BrainProcess): BrainProcess {
    this.#brains.push(b);
    return b;
  }

  /** The mock systems have different certificates; combine them into one file for the brain to trust. */
  trust(...forges: MockForge[]): Record<string, string> {
    const file = join(this.dir('ca-'), 'ca.crt');
    writeFileSync(file, forges.map((f) => readFileSync(f.caFile, 'utf8')).join('\n'));
    return { NODE_EXTRA_CA_CERTS: file };
  }

  async killBrains() {
    for (const b of this.#brains.splice(0)) {
      b.kill('SIGKILL');
      await b.exited;
    }
  }

  async close(...forges: (MockForge | undefined)[]) {
    await this.killBrains();
    await this.mock.stop();
    for (const f of forges) await f?.stop();
    // After the brain is killed, its processes take a moment to exit and may still be writing.
    for (const d of this.#dirs) await rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const missing = new Set(this.mock.requests.flatMap((r) => (r.raw ? undocumented(r.raw) : [])));
    assert.deepEqual(
      [...missing],
      [],
      'the agent received content that is not registered; add it to scripts/prompts.ts',
    );
  }
}

/** The card of a question has a result, or stopped to wait for someone. Queued does not count. */
export const TURN_END = / (?:机器人|Bot): [✓✗⏸■] (?!排队中|Queued)/u;

/** Says something, waits for the turn to end and returns all output meanwhile. */
export async function turn(b: BrainProcess, text: string): Promise<string> {
  const from = b.output.length;
  b.send(text);
  await b.waitFor(TURN_END, 120_000, from);
  return b.output.slice(from);
}

/** Looked up in the brain's database. */
export function rows(dataDir: string, sql: string): Record<string, string | number>[] {
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { readOnly: true });
  try {
    return db.prepare(sql).all() as Record<string, string | number>[];
  } finally {
    db.close();
  }
}

/** Whether the service uses the current configuration yet (D-109); the admin console looks at the same place. */
export function appliedOf(dataDir: string): Applied {
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  try {
    return readApplied({ dataDir, db, secrets: new Secrets(dataDir) });
  } finally {
    db.close();
  }
}
