// The virtual machine, through limactl (D-122).
import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import type { Network } from './network.ts';
import { memoryOf, VM_OPTIONS } from './system.ts';
import { PROXY_PORT } from './way.ts';

export const NAME = 'th';
const ACCOUNT = 'team-harness';
/** Where the 127.0.0.1 of the computer is in Lima's network. */
const LOOPBACK = '192.168.5.2';
const START_MS = 20 * 60_000;
/** Downloads the system first. */
const CREATE_MS = 60 * 60_000;
const OFF_MS = 60_000;

export interface VmOptions {
  limactl: string;
  /** LIMA_HOME. */
  home: string;
}

interface How {
  input?: string;
  ms?: number;
  env?: Record<string, string>;
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

/** The script in vm.yaml that prepares the system. */
export function preparation(yaml = readFileSync(new URL('./vm.yaml', import.meta.url), 'utf8')): string {
  const [, script] = /^ {2}script: \|\n((?: {4}.*\n|\n)+)probes:/m.exec(yaml) ?? [];
  if (!script) throw new Error('vm.yaml has no script');
  return script.replaceAll(/^ {4}/gm, '');
}

/** What Lima takes the proxy for the system inside from. Both spellings, or it would prefer the one of this computer. */
const both = (host: string) =>
  Object.entries({ https_proxy: host, http_proxy: host, no_proxy: 'localhost,127.0.0.1,::1' })
    .flatMap(([name, value]) => [name.toUpperCase(), name].map((n): [string, string] => [n, value]))
    .sort();
const VIA = Object.fromEntries(both(`http://127.0.0.1:${PROXY_PORT}`));

/**
 * Sets our own proxy (way.ts) in /etc/environment, as Lima does at a start, for a virtual machine that was started by a
 * version that set another one. Lima removes everything between such marks at the next start.
 */
export function withProxy(): string {
  const lines = both(`http://${LOOPBACK}:${PROXY_PORT}`).map((e) => e.join('='));
  return `sed -i -E -e '/^#LIMA-START team-harness$/,/^#LIMA-END$/d' -e '/^(https?|no)_proxy=/Id' -e '$a\\' /etc/environment
cat >> /etc/environment <<'PROXY'
${['#LIMA-START team-harness', ...lines, '#LIMA-END'].join('\n')}
PROXY
`;
}

export class Vm {
  readonly #o: VmOptions;
  readonly #env: NodeJS.ProcessEnv;

  constructor(o: VmOptions) {
    this.#o = o;
    this.#env = { ...process.env, LIMA_HOME: o.home };
  }

  /** Starts limactl without waiting for it. */
  spawn(
    args: string[],
    stdio: 'pipe' | 'inherit' | ('pipe' | 'inherit' | 'ignore')[] = 'pipe',
    env: Record<string, string> = {},
  ): ChildProcess {
    return spawn(this.#o.limactl, args, { env: { ...this.#env, ...env }, stdio, windowsHide: true });
  }

  #run(args: string[], { input = '', ms = 60_000, env = {} }: How = {}): Promise<Ran> {
    return new Promise((resolve, reject) => {
      const child = this.spawn(args, 'pipe', env);
      let [out, err] = ['', ''];
      const timer = setTimeout(() => child.kill('SIGKILL'), ms);
      child.stdout?.on('data', (b) => {
        out += b;
      });
      child.stderr?.on('data', (b) => {
        err = (err + b).slice(-4000);
      });
      child.once('error', (e) => {
        clearTimeout(timer);
        reject(new Error(tr`Cannot run Lima: ${e.message}`));
      });
      const over = (code: number | null) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, out, err });
      };
      child.once('close', over);
      // What Lima leaves running, the virtual machine and its ssh, may keep the output open for good.
      child.once('exit', (code) => setTimeout(over, 500, code).unref());
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    });
  }

  async #must(args: string[], o?: How): Promise<string> {
    const { code, out, err } = await this.#run(args, o);
    if (code) throw new Error(err.trim().split('\n').slice(-5).join('\n') || `limactl ${args[0]}: ${code}`);
    return out;
  }

  /** The arguments for a command as the account of the service; tty for one that a person uses. */
  asService = (command: string[], tty = false) => [
    ...['shell', `--tty=${tty}`, '--workdir', '/', NAME, 'sudo', '-iu', ACCOUNT],
    ...command,
  ];

  service = (command: string[], o?: How) => this.#must(this.asService(command), o);

  #root = (command: string[], o?: How) =>
    this.#must(['shell', '--tty=false', '--workdir', '/', NAME, 'sudo', ...command], o);

  /** undefined if there is none. */
  async status(): Promise<string | undefined> {
    const { out } = await this.#run(['list', '--format=json']);
    for (const l of out.split('\n').filter(Boolean)) {
      const vm = JSON.parse(l) as { name: string; status: string };
      if (vm.name === NAME) return vm.status;
    }
    return undefined;
  }

  running = async () => (await this.status()) === 'Running';

  /** What it occupies on this computer, in bytes; undefined if that cannot be told. */
  memory = () => memoryOf(join(this.#o.home, NAME));

  /** Creates it from the configuration file and prepares the system in it. */
  async create(yaml: string, { memory, cpus }: { memory: number; cpus: number }) {
    const size = [...VM_OPTIONS, `--memory=${memory}`, `--cpus=${cpus}`];
    const o = { ms: CREATE_MS, env: VIA };
    await this.#must(['start', '--tty=false', '--timeout=30m', `--name=${NAME}`, ...size, yaml], o);
  }

  /** Deletes it with everything in it. */
  async remove() {
    await this.#must(['delete', '--force', NAME]);
  }

  async start() {
    await this.#must(['start', '--tty=false', '--timeout=20m', NAME], { ms: START_MS, env: VIA });
  }

  /**
   * Prepares the running system for this version. Lima only does so at a start, with the script from when
   * the virtual machine was created.
   */
  async prepare() {
    await this.#root(['bash', '-s'], { input: withProxy() + preparation(), ms: START_MS });
  }

  /**
   * Shut down by the system inside: on Windows, `limactl stop` does not reach a virtual machine that was started from
   * another window. If that does not work, it is ended the hard way.
   */
  async stop() {
    await this.#root(['systemctl', 'poweroff']).catch(() => {});
    for (const end = Date.now() + OFF_MS; Date.now() < end; await delay(500)) if (!(await this.running())) return;
    await this.#must(['stop', '--force', NAME]);
  }

  /**
   * Tells the virtual machine the addresses of this computer: the service offers them to colleagues, and its firewall
   * keeps the service away from them, except for the ports of its proxies, which the network line uses (vm.yaml has the
   * program that receives this).
   */
  async tell({ inside, all }: Network, proxies: number[]) {
    const of = (v6: boolean) => all.filter((a) => a.includes(':') === v6).join(', ');
    const input = `${JSON.stringify({ addresses: inside, loopback: LOOPBACK })}\n${of(false)}\n${of(true)}\n${proxies.join(', ')}\n`;
    await this.#root(['/usr/local/sbin/team-harness-outside'], { input });
  }

  /** Forwards a port on this address of the computer to the same one inside, for as long as the process runs. */
  forward(address: string, port: number): ChildProcess {
    const at = address.includes(':') ? `[${address}]` : address;
    const options = [
      ...['ControlMaster=no', 'ControlPath=none', 'ExitOnForwardFailure=yes'],
      // Notices a connection that did not survive sleeping.
      ...['ServerAliveInterval=15', 'ServerAliveCountMax=3'],
    ].flatMap((o) => ['-o', o]);
    return spawn(
      'ssh',
      [
        ...['-F', join(this.#o.home, NAME, 'ssh.config'), ...options],
        ...['-N', '-L', `${at}:${port}:127.0.0.1:${port}`, `lima-${NAME}`],
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );
  }
}
