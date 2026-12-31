// A fake local computer with its own home directory: really runs the install script with the command from the card,
// then opens it again from the start script.
// Only the three programs to download are placed in advance: Node is the one running the tests, and the agent and the
// desktop control program come from the caller.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLAUDE_VERSION, DRIVER_VERSION, NODE_VERSION } from '../../src/computers/index.ts';
import { until } from './channel-drivers.ts';

export class FakeComputer {
  readonly home = mkdtempSync(join(homedir(), 'th-computer-'));
  readonly root = join(this.home, '.team-harness-computer');
  #child: ChildProcess | undefined;
  readonly #env: Record<string, string>;
  said = '';

  /**
   * claude: the agent's main program, or a small script (stub-claude.mjs) if not given. driver: the desktop control
   * program.
   */
  constructor(o: { claude?: string; driver?: string; env?: Record<string, string> } = {}) {
    this.#env = o.env ?? {};
    const tool = (path: string, target: string) => {
      mkdirSync(dirname(join(this.root, path)), { recursive: true });
      symlinkSync(target, join(this.root, path));
    };
    tool(`node-v${NODE_VERSION}-${process.platform}-${process.arch}/bin/node`, process.execPath);
    const stub = new URL('./stub-claude.mjs', import.meta.url).pathname;
    tool(`tools/claude-${CLAUDE_VERSION}/claude`, o.claude ?? stub);
    tool(`tools/cua-driver-${DRIVER_VERSION}/cua-driver`, o.driver ?? '/bin/true');
    mkdirSync(join(this.home, 'Desktop'));
  }

  /** Pastes the command, presses Enter and confirms. Returns the 6 digits on the screen. */
  async pair(command: string, answer = 'y'): Promise<string> {
    this.#run(['-c', command]);
    this.#child?.stdin?.write(`${answer}\n`);
    await until('the computer shows the digits', () => /核对数字：\d{3} \d{3}/.test(this.said)).catch((e: Error) => {
      throw new Error(`${e.message}\nOn the computer: ${this.said}`);
    });
    return (/核对数字：(\d{3} \d{3})/.exec(this.said)?.[1] ?? '').replace(' ', '');
  }

  /** Runs a command and waits for it to end. */
  async command(command: string): Promise<string> {
    this.#run(['-c', command]);
    await this.ended();
    return this.said;
  }

  /** Pastes the command and presses Enter without waiting for the end. */
  paste(command: string) {
    this.#run(['-c', command]);
  }

  /** Double-clicks the icon on the desktop. */
  open() {
    this.#run([join(this.root, 'connect.command')]);
  }

  /** Closes the window. */
  close = () => this.#signal('SIGHUP');

  /**
   * Freezes or releases every connection program on the computer, like losing the network; they go on after the
   * release.
   */
  freeze = () => this.#signal('SIGSTOP');
  thaw = () => this.#signal('SIGCONT');

  ended = () =>
    until('the connection program exits', () => this.#child?.exitCode !== null || !!this.#child?.signalCode);

  get pairing(): { key: string; cert: string; server: string } {
    return JSON.parse(readFileSync(join(this.root, 'pairing.json'), 'utf8'));
  }

  /** Processes still alive on this computer whose environment contains this. */
  alive(text: string): number[] {
    return readdirSync('/proc').flatMap((d) => {
      try {
        const line = readFileSync(`/proc/${d}/cmdline`, 'utf8') + readFileSync(`/proc/${d}/environ`, 'utf8');
        return /^\d+$/.test(d) && line.includes(this.home) && line.includes(text) ? [Number(d)] : [];
      } catch {
        return [];
      }
    });
  }

  dispose() {
    this.#signal('SIGCONT');
    this.#signal('SIGKILL');
    rmSync(this.home, { recursive: true, force: true });
  }

  #run(args: string[]) {
    this.said = '';
    const env = { PATH: process.env.PATH, HOME: this.home, LANG: 'C.UTF-8', ...this.#env };
    const child = spawn('sh', args, { env, detached: true, stdio: 'pipe' });
    this.#child = child;
    for (const s of [child.stdout, child.stderr])
      s.on('data', (b: Buffer) => {
        this.said += b;
      });
  }

  #signal(s: NodeJS.Signals) {
    try {
      process.kill(-(this.#child?.pid as number), s);
    } catch {}
  }
}
