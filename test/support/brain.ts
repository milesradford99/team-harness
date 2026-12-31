// For scenario tests: runs the brain as a black-box process and talks to it through the stdin and stdout of the
// terminal adapter.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETUP, type Settings, writeSettings } from '../../src/config/index.ts';
import { snapshotKey, snapshotState } from '../../src/executor/index.ts';

/** The entry point of the team-harness command, straight from the source. */
export const CLI = fileURLToPath(new URL('../../src/brain/cli.ts', import.meta.url));
export const NODE_ARGS = [
  '--disable-warning=ExperimentalWarning',
  '--disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED',
];

/** An API key account for the mock model service; its key is called model in secrets.json. */
export const keyAccount = (url: string, name = '模拟服务') => ({ type: 'key', name, url, auth: 'x-api-key' }) as const;

/**
 * Writes config.json. No channel means the terminal, and no model means the test default, with the account model; in
 * direct mode there is no model to write.
 */
export function configure(dataDir: string, o: Partial<Settings> & { modelUrl: string }) {
  const { modelUrl, ...rest } = o;
  const model = { account: 'model', name: 'claude-sonnet-5-5' };
  const accounts = { ...(o.direct ? {} : { model: keyAccount(modelUrl) }), ...o.accounts };
  writeSettings(dataDir, {
    ...(o.direct ? {} : { model }),
    ...{ channel: o.feishu ? 'feishu' : 'terminal', ...rest },
    ...(Object.keys(accounts).length ? { accounts } : {}),
  });
}

/**
 * Without env/setup.sh in the Harness repository, the default script builds the shared environment, which downloads
 * hundreds of MB.
 * Tests and demos record that a build has just failed, so the brain does not try again within an hour; a repository
 * with its own script is built as usual.
 */
export function skipDefaultSetup(dataDir: string) {
  const file = join(dataDir, 'env/state.json');
  if (existsSync(file)) return;
  mkdirSync(join(dataDir, 'env'), { recursive: true });
  const why = 'tests and demos do not build';
  const failed = { script: snapshotKey(DEFAULT_SETUP), at: Date.now(), why, platform: snapshotKey('') };
  writeFileSync(file, JSON.stringify({ failed }));
  // If the record's format changes and the brain does not recognize it, every test really downloads and installs in the
  // background: slower, but nothing fails.
  assert.equal(
    snapshotState(dataDir).failed?.why,
    why,
    'the brain does not recognize this record and would really build the shared environment',
  );
}

/**
 * The environment for the brain and the web page, with only a few variables. What the product retries after a minute,
 * or looks at every 15 seconds to a minute, does not wait in tests; cases that check "not yet" set a longer time
 * themselves. npm test provides the compile cache, so each process need not strip types and compile again.
 */
export const cleanEnv = (): Record<string, string | undefined> => ({
  ...{ PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', TEAM_HARNESS_LANGUAGE: 'zh' },
  ...{ TH_RETRY_MS: '500,500,500,500', TH_LOOK_MS: '200', TH_SITE_GAP_MS: '500' },
  ...(process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE } : {}),
});

/**
 * Keeps what a brain says in the directory TH_TEST_LOGS, one file per process, named after the test. GitHub offers them
 * for download when a check fails: not every failure shows the log itself, and the data directory is gone by then.
 */
function keepLog(child: ChildProcess) {
  const dir = process.env.TH_TEST_LOGS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${basename(process.argv[1] ?? 'test', '.test.ts')}-${child.pid}.log`);
  const write = (b: Buffer) => appendFileSync(file, b);
  child.stdout?.on('data', write);
  child.stderr?.on('data', write);
}

export class BrainProcess {
  readonly #child: ChildProcess;
  readonly exited: Promise<number | null>;
  #out = '';
  #err = '';

  private constructor(child: ChildProcess) {
    this.#child = child;
    keepLog(child);
    child.stdout?.on('data', (b: Buffer) => {
      this.#out += b.toString('utf8');
    });
    child.stderr?.on('data', (b: Buffer) => {
      this.#err += b.toString('utf8');
    });
    this.exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  }

  /**
   * Writes the configuration and starts a brain. The environment has only a few variables: proxy settings and the like
   * on the host should not affect the brain.
   */
  static start(o: {
    dataDir: string;
    modelUrl: string;
    user?: string;
    settings?: Partial<Settings>;
    env?: Record<string, string>;
  }): BrainProcess {
    skipDefaultSetup(o.dataDir);
    configure(o.dataDir, { modelUrl: o.modelUrl, ...o.settings });
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', o.dataDir, '--as', o.user ?? 'alice'];
    return BrainProcess.launch(process.execPath, args, o.env);
  }

  /** Starts a brain that is already configured, with a command given by the caller (such as an installed package). */
  static launch(command: string, args: string[], env: Record<string, string> = {}): BrainProcess {
    const at = args.indexOf('--data-dir') + 1;
    if (args.includes('start') && at) skipDefaultSetup(args[at] as string);
    return new BrainProcess(spawn(command, args, { env: { ...cleanEnv(), ...env }, stdio: ['pipe', 'pipe', 'pipe'] }));
  }

  /** Runs a command to its end. Waits asynchronously, because the mock model and code platform live in this process. */
  static async command(command: string, args: string[], env: Record<string, string>, input = '') {
    const p = BrainProcess.launch(command, args, env);
    p.#child.stdin?.end(input);
    const status = await p.exited;
    return { status, stdout: p.#out, stderr: p.#err };
  }

  get pid(): number {
    return this.#child.pid ?? 0;
  }

  get output(): string {
    return this.#out;
  }

  /** The brain's own log (stderr). */
  get errors(): string {
    return this.#err;
  }

  send(line: string) {
    this.#child.stdin?.write(`${line}\n`);
  }

  /** Waits for matching output (searching from from) and returns the line that matched. */
  async waitFor(re: RegExp, timeoutMs = 60_000, from = 0): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = this.#out
        .slice(from)
        .split('\n')
        .find((l) => re.test(l));
      if (hit) return hit;
      if (this.#child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // When a turn fails, the brain's log has the path of the runner log; include its tail too, or CI shows no reason.
    const log = /runner 日志：(\S+?)）/.exec(this.#err)?.[1];
    let tail = '';
    try {
      tail = log ? `\n--- ${log} ---\n${readFileSync(log, 'utf8').split('\n').slice(-40).join('\n')}` : '';
    } catch {}
    throw new Error(`did not see ${re}\n--- stdout ---\n${this.#out}\n--- stderr ---\n${this.#err}${tail}`);
  }

  kill(signal: NodeJS.Signals = 'SIGTERM') {
    this.#child.kill(signal);
  }
}

/**
 * Waits until a condition holds and fails on timeout. When what is a function, it is evaluated at the timeout, to
 * describe the state at that moment.
 */
export async function until(cond: () => boolean, timeoutMs: number, what: string | (() => string)) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out: ${typeof what === 'string' ? what : what()}`);
}

/** Processes whose command line contains marker (seen from the host, which can see processes in the sandbox). */
export function processesWith(marker: string): number[] {
  const out: number[] = [];
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
      if (cmd.includes(marker) && Number(pid) !== process.pid) out.push(Number(pid));
    } catch {}
  }
  return out;
}

/**
 * Whether this very command is running, such as `sleep 299.1`. A shell that will run it later has it in its command line
 * too, so processesWith finds it before the steps in front of it are done.
 */
export const isRunning = (command: string): boolean =>
  processesWith(command).some((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trimEnd() === command;
    } catch {
      return false;
    }
  });

/**
 * Waits until every process whose command line contains marker has exited; when some remain, the error names them: pid,
 * parent, state, age and command line.
 */
export const untilGone = (marker: string, timeoutMs: number, what: string) =>
  until(
    () => processesWith(marker).length === 0,
    timeoutMs,
    () => {
      const pids = processesWith(marker);
      if (!pids.length) return `${what} (just exited)`;
      const args = ['-ww', '-o', 'pid=,ppid=,stat=,etime=,command=', '-p', pids.join(',')];
      // ps returns 1 when there are none.
      return `${what}; still there:\n${spawnSync('ps', args, { encoding: 'utf8' }).stdout || '(just exited)'}`;
    },
  );
