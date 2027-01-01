// Starts a tool process (D-79, INV-17): puts the program files in place, runs it once in a sandbox of its own, collects
// the output, stops it when time is up, and leaves nothing behind. In the sandbox it cannot see the data directory, the
// home directory, /tmp or anything else of the machine that is not part of the system, can only connect to declared
// addresses, and has only the declared credentials in its environment.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolOutcome, ToolProcess, ToolRunner } from '../contracts/index.ts';
import { language, tr } from '../lang/index.ts';
import { createBrowser } from './browser.ts';
import { chromeProgram } from './browser-chrome.ts';
import { removeTree } from './recycle.ts';
import { ensureDir, writeFile } from './safe-fs.ts';
import { binOf, createPrograms, tidyPrograms } from './tool-programs.ts';
import type { ToolInit } from './tool-runner.ts';
import { hidden, machineRules, toolPath } from './toolchains.ts';

const RUNNER = fileURLToPath(new URL('./tool-runner.ts', import.meta.url));
/**
 * Local ports forwarded in the sandbox are numbered from here. Each tool process has a network namespace of its own, so
 * they do not collide.
 */
const FIRST_PORT = 20001;
/** When time is up, how long the runner has to clean up. */
const GRACE_MS = 3000;

/**
 * Three variables for each declared address: where to connect (the forwarded local port) and the original
 * address.
 */
function addresses(connect: Record<string, string>) {
  const env: Record<string, string> = {};
  const forwards: ToolInit['forwards'] = [];
  for (const [i, [name, to]] of Object.entries(connect).entries()) {
    const port = FIRST_PORT + i;
    // A wildcard for hosts cannot be forwarded to a local port; only HTTPS programs that use the proxy can connect.
    if (to.startsWith('*')) continue;
    forwards.push({ port, to });
    env[`${name}_HOST`] = '127.0.0.1';
    env[`${name}_PORT`] = String(port);
    env[`${name}_ADDR`] = to;
  }
  return { env, forwards };
}

function initOf(p: ToolProcess, dataDir: string, dir: string, tmp: string): ToolInit {
  const machine = machineRules([]);
  const { env, forwards } = addresses(p.connect);
  // `node` is always the service's own, whether or not the machine has one and in whatever version. A company CA file
  // is often in the home directory; unless it is allowed, programs cannot read it and print a warning.
  const { NODE_EXTRA_CA_CERTS: ca } = process.env;
  const bins = (p.install ?? []).map((x) => binOf(dataDir, x));
  const argv = p.argv[0] === 'node' ? [process.execPath, ...p.argv.slice(1)] : p.argv;
  return {
    argv,
    cwd: dir,
    env: {
      PATH: [...bins, ...toolPath()].join(delimiter),
      LANG: process.env.LANG ?? 'C.UTF-8',
      ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
      // Node versions that know this variable (22.21 and later) use the proxy by themselves. The feature is still
      // experimental, so without turning that off there would be a warning every time.
      NODE_USE_ENV_PROXY: '1',
      NODE_OPTIONS: '--disable-warning=UNDICI-EHPA',
      // Without it, bash takes a socket on standard input for a remote login and reads .bashrc.
      SHLVL: '1',
      ...(ca ? { NODE_EXTRA_CA_CERTS: ca } : {}),
      ...p.env,
      ...env,
      HOME: tmp,
      TMPDIR: tmp,
      CLAUDE_CODE_TMPDIR: tmp,
    },
    hosts: [...new Set(Object.values(p.connect))],
    forwards,
    filesystem: {
      denyRead: [...machine.denyRead, dataDir, '/tmp'],
      allowRead: [
        ...machine.allowRead,
        dir,
        tmp,
        ...bins,
        ...(p.programs ?? []).map((d) => realpathSync(d)).filter(hidden),
      ],
      allowWrite: [tmp],
      denyWrite: [dir],
    },
  };
}

/**
 * Puts the files that came with the command in place. They must not replace the tool's own program, or replacing it
 * would be a way to get the credentials.
 */
function place(dir: string, { files, attached = [] }: ToolProcess) {
  const under = (a: string, b: string) => `${a}/`.toLowerCase().startsWith(`${b}/`.toLowerCase());
  for (const f of attached) {
    if (files.some((own) => under(own.path, f.path) || under(f.path, own.path)))
      throw new Error(tr`The file ${f.path} has the same name as one of the tool's own files. Rename it and try again`);
    ensureDir(dir, dirname(join(dir, f.path)));
    writeFileSync(join(dir, f.path), f.content, { flag: 'wx' });
  }
}

/** Collects one stream of output and calls a stop when it goes over the limit. */
function collect(stream: NodeJS.ReadableStream, max: number, full: () => void) {
  const chunks: Buffer[] = [];
  let size = 0;
  stream.on('data', (d: Buffer) => {
    const room = max - size;
    size += d.length;
    if (room > 0) chunks.push(d.subarray(0, room));
    if (size > max) full();
  });
  return () => Buffer.concat(chunks).toString('utf8');
}

const OWN = process.pid.toString(36);
const cleaned = new Set<string>();
let count = 0;

/**
 * Removes what processes that have exited left behind, but not what belongs to other processes or is in use by this
 * one. One process may create several runners (the admin console makes one per click).
 */
function clean(base: string) {
  const running = (pid: string) => {
    try {
      return process.kill(Number.parseInt(pid, 36), 0);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  for (const name of existsSync(base) ? readdirSync(base) : []) {
    const [pid = ''] = name.split('-');
    if (pid === OWN ? !cleaned.has(base) : !running(pid)) rmSync(join(base, name), { recursive: true, force: true });
  }
  cleaned.add(base);
}

/**
 * who: the service and commands on the machine each have their own directory. proxy: the network line's current local
 * proxy, for the browser of website logins.
 */
export function createToolRunner(dataDir: string, who: 'brain' | 'cli' = 'brain', proxy = () => ''): ToolRunner {
  // The path has to be short: srt puts the proxy's socket below it (session-dir.ts has the calculation).
  const base = join(dataDir, 't', who[0] as string);
  clean(base);

  const run = (p: ToolProcess, root: string): Promise<ToolOutcome> => {
    const [dir, tmp] = [join(root, 'p'), join(root, 'tmp')];
    for (const d of [dir, tmp]) mkdirSync(d, { recursive: true });
    for (const f of p.files) writeFile(dir, f.path, f.content, f.executable);
    place(dir, p);
    const child = spawn(process.execPath, [RUNNER], {
      cwd: tmp,
      // The runner itself does not need the credentials; they are only passed with init.
      env: { PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, LANG: process.env.LANG, TEAM_HARNESS_LANGUAGE: language },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    });
    let stopped: ToolOutcome['stopped'];
    let failed: string | undefined;
    const stop = (why: 'timeout' | 'output') => {
      if (stopped) return;
      stopped = why;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), GRACE_MS).unref();
    };
    // All three streams are 'pipe', so they always exist.
    const streams = child as typeof child & { stdin: NodeJS.WritableStream };
    const out = collect(child.stdout as NodeJS.ReadableStream, p.maxOutput, () => stop('output'));
    const err = collect(child.stderr as NodeJS.ReadableStream, p.maxOutput, () => stop('output'));
    child.on('message', (m: { failed: string }) => {
      failed = m.failed;
    });
    // If the program exits before reading all of its input, writing to the pipe fails; the exit code is enough.
    streams.stdin.on('error', () => {});
    child.send(initOf(p, dataDir, dir, tmp));
    streams.stdin.end(p.input);
    const timer = setTimeout(() => stop('timeout'), p.timeoutMs);
    return new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        if (failed !== undefined) return reject(new Error(tr`Cannot start the tool's sandbox: ${failed}`));
        resolve({ code: stopped ? null : code, out: out(), err: err(), ...(stopped ? { stopped } : {}) });
      });
    });
  };

  const install = createPrograms(dataDir);
  const browser = createBrowser(dataDir, proxy);
  /** Opens a tab for this call; the process only learns its one-time address (INV-21). */
  const tabFor = async (p: ToolProcess, root: string) => {
    if (!p.browser) return undefined;
    const { port, id } = await browser.open({ hosts: p.browser.hosts, dir: join(root, 'p') });
    const own = { env: { ...p.env, BROWSER_TAB: id }, connect: { ...p.connect, BROWSER: `127.0.0.1:${port}` } };
    return { id, p: { ...p, ...own } };
  };
  return {
    install,
    tidy: (keep) => tidyPrograms(dataDir, [...keep, ...(browser.installed() ? [chromeProgram() ?? []] : [])].flat()),
    async run(p) {
      // Downloads do not count towards the time of this call.
      if (p.install) await install(p.install);
      const root = join(base, `${OWN}-${(count++ % 1296).toString(36)}`);
      const tab = await tabFor(p, root);
      try {
        return await run(tab?.p ?? p, root);
      } finally {
        if (tab) await browser.close(tab.id).catch(() => {});
        if (existsSync(dirname(root))) await removeTree(root);
      }
    },
  };
}
