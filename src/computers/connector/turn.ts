// A turn on this computer: puts the files in place, starts the complete agent, connects its input and output to the
// service, and returns the files in out/ at the end.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tr } from '../../lang/index.ts';
import { type Head, pieces } from '../frames.ts';
import { CLAUDE_HOME, TASKS } from './home.ts';
import { ModelPort } from './model-port.ts';
import { MARK, stopAll } from './processes.ts';
import { DRIVER_ENV } from './tools.ts';

const MAX_FILE = 30 * 1024 * 1024;
const MAX_FILES = 10;

/**
 * Gets the environment variables of the computer's owner as they are, except those that change where the agent connects
 * or whose account it uses.
 */
function envOf(run: string, base: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const own = Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC|CLAUDE|NODE_USE_ENV_PROXY)/i.test(k));
  return {
    ...Object.fromEntries(own),
    ...DRIVER_ENV,
    ...extra,
    CLAUDE_CONFIG_DIR: CLAUDE_HOME,
    CLAUDE_CODE_USE_POWERSHELL_TOOL: '1',
    ANTHROPIC_BASE_URL: base,
    // The real credentials are only with the service.
    ANTHROPIC_API_KEY: 'on-the-server',
    // On computers with a system proxy, ports of this machine must not go through it.
    NO_PROXY: ['127.0.0.1', process.env.NO_PROXY ?? process.env.no_proxy].filter(Boolean).join(','),
    [MARK]: run,
  };
}

/**
 * The program that acts for the agent, sent together with the connector (D-95). It is .ts when run directly from source
 * and .js in an installed package.
 */
const HANDS = fileURLToPath(new URL(`./hands${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url));

const once = (f: () => void) => {
  let called = false;
  return () => {
    if (!called) f();
    called = true;
  };
};

export class Turn {
  readonly #run: string;
  readonly #claude: string;
  readonly #dir: string;
  readonly #head: Head;
  readonly #say: (head: Head, body?: Uint8Array) => void;
  readonly #port: ModelPort;
  readonly #files = new Map<string, { executable: boolean; data: Buffer[] }>();
  /** Input that arrived before it was started. */
  #early: (Buffer | null)[] = [];
  #child: ChildProcess | undefined;
  #over = false;
  readonly #ended: () => void;

  constructor(o: { head: Head; claude: string; say: (head: Head, body?: Uint8Array) => void; ended: () => void }) {
    this.#head = o.head;
    this.#run = String(o.head.run);
    this.#claude = o.claude;
    this.#ended = o.ended;
    this.#dir = join(TASKS, String(o.head.task));
    this.#say = (head, body) => this.#over || o.say({ ...head, run: this.#run }, body);
    this.#port = new ModelPort(this.#say);
  }

  receive(head: Head, body: Buffer) {
    const { t } = head;
    if (t === 'put') this.#files.set(String(head.path), { executable: !!head.executable, data: [] });
    else if (t === 'put-data') this.#files.get(String(head.path))?.data.push(body);
    else if (t === 'go') void this.#go().catch((e: Error) => this.#failed(e));
    else if (t === 'in') this.#input(body);
    else if (t === 'in-end') this.#input(null);
    else if (t === 'kill') this.stop();
    else this.#port.receive(head, body);
  }

  /** Stops it, including what it left in the background. */
  stop() {
    if (this.#over) return;
    if (this.#child?.pid) stopAll(this.#child.pid, this.#run);
    this.#end(137);
  }

  async #go() {
    const out = join(this.#dir, 'out');
    rmSync(out, { recursive: true, force: true });
    for (const d of [out, join(this.#dir, 'in'), CLAUDE_HOME]) mkdirSync(d, { recursive: true });
    for (const [path, { executable, data }] of this.#files) {
      const file = join(this.#dir, ...path.split('/'));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.concat(data), { mode: executable ? 0o755 : 0o644 });
    }
    this.#files.clear();
    const hands = !!this.#head.hands;
    // If the agent is not here, nothing asks for a model and no port is opened; the owner's environment variables are
    // passed as they are, as if they typed the commands themselves.
    const base = hands ? '' : await this.#port.open();
    if (this.#over) return this.#port.close();
    const env = hands
      ? { ...process.env, ...DRIVER_ENV, [MARK]: this.#run }
      : envOf(this.#run, base, this.#head.env as Record<string, string>);
    const [program, args] = hands
      ? [process.execPath, ['--disable-warning=ExperimentalWarning', HANDS]]
      : [this.#claude, this.#head.args as string[]];
    const child = spawn(program, args, { cwd: this.#dir, env, windowsHide: true });
    this.#child = child;
    child.stdin.on('error', () => {});
    child.on('error', (e) => this.#failed(e));
    child.stdout.on('data', (b: Buffer) => this.#pass('out', b));
    child.stderr.on('data', (b: Buffer) => this.#pass('err', b));
    child.on('exit', (code) => {
      // When the main program has ended, whatever it left in the background is stopped too instead of running on the
      // computer forever.
      stopAll(child.pid as number, this.#run);
      // Waits until its last output is read, but not forever if a background program that cannot be stopped holds on to
      // it.
      const done = once(() => this.#finished(code ?? 1));
      child.on('close', done);
      setTimeout(done, 1000).unref();
    });
    // Keeps a Mac from falling asleep while working.
    if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(child.pid)], { stdio: 'ignore' });
    for (const b of this.#early.splice(0)) this.#input(b);
  }

  #input(b: Buffer | null) {
    const stdin = this.#child?.stdin;
    if (!stdin) this.#early.push(b);
    else if (b) stdin.write(b);
    else stdin.end();
  }

  #pass(t: 'out' | 'err', b: Buffer) {
    for (const p of pieces(b)) this.#say({ t }, p);
  }

  #failed(e: Error) {
    this.#pass('err', Buffer.from(tr`Cannot start the agent on the computer: ${e.message}\n`));
    this.#end(1);
  }

  #finished(code: number) {
    const out = join(this.#dir, 'out');
    let n = 0;
    try {
      for (const e of readdirSync(out, { withFileTypes: true })) {
        const path = join(out, e.name);
        if (!e.isFile() || e.name.startsWith('.') || n >= MAX_FILES || statSync(path).size > MAX_FILE) continue;
        n++;
        for (const p of pieces(readFileSync(path))) this.#say({ t: 'file', name: e.name }, p);
        this.#say({ t: 'file', name: e.name, end: true });
      }
    } catch (e) {
      this.#pass('err', Buffer.from(tr`Cannot read the files to return: ${(e as Error).message}\n`));
    }
    this.#end(code);
  }

  #end(code: number) {
    if (this.#over) return;
    this.#say({ t: 'exit', code });
    this.#over = true;
    this.#port.close();
    this.#ended();
  }
}
