// Acts on this computer when the agent itself stays with the service (D-95): runs commands, transfers files and
// controls the screen.
// One request per line on standard input and one answer per line on standard output, matched by id; it exits when
// standard input closes, and turn.ts cleans up the processes it started.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { tr } from '../../lang/index.ts';
import { HOME } from './home.ts';
import { Screen } from './screen.ts';

type Ask = Record<string, unknown>;

/**
 * At most this many bytes of output are returned at a time, like the command tool built into Claude Code. Beyond that,
 * it would store them in a file and show the model only a small part of the beginning.
 */
const MAX_OUTPUT = 30_000;
/** Files are sent piece by piece, so no message gets too large and resending after a disconnection is quick. */
const PIECE = 2 * 1024 * 1024;

const WINDOWS = process.platform === 'win32';

/** Uses the owner's own shell, so commands are written the way they are used to. */
function shell(command: string): [program: string, args: string[]] {
  if (WINDOWS) {
    const utf8 = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;';
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${utf8}${command}`]];
  }
  const own = process.env.SHELL ?? '';
  return [/\/(bash|zsh)$/.test(own) ? own : '/bin/sh', ['-c', command]];
}

/** `~` is the home directory, and relative paths start from the directory of this task. */
const at = (path: unknown) => resolve(String(path).replace(/^~(?=$|[/\\])/, HOME));

/**
 * One command. Its output goes straight into a file: programs left in the background can hold on to it without
 * blocking, and long output can be looked through later.
 */
class Command {
  readonly #child: ChildProcess;
  readonly #log: string;
  readonly #text = new StringDecoder('utf8');
  readonly #ended: Promise<void>;
  #seen = 0;
  #code: number | string | undefined;

  constructor(id: number, command: string, cwd: string) {
    this.#log = resolve('logs', `${id}.log`);
    mkdirSync(dirname(this.#log), { recursive: true });
    const out = openSync(this.#log, 'w');
    const [program, args] = shell(command);
    // A group of its own, so that it alone can be stopped.
    this.#child = spawn(program, args, {
      ...{ cwd, detached: !WINDOWS, windowsHide: true },
      stdio: ['ignore', out, out],
    });
    closeSync(out);
    this.#ended = new Promise((done) => {
      this.#child.on('error', (e) => {
        this.#code ??= tr`Cannot run it: ${e.message}`;
        done();
      });
      this.#child.on('exit', (code, signal) => {
        this.#code ??= code ?? `${signal}`;
        done();
      });
    });
  }

  async wait(ms: number) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.#ended,
      new Promise((r) => {
        timer = setTimeout(r, ms);
      }),
    ]);
    clearTimeout(timer);
    return this.#told();
  }

  stop() {
    const { pid } = this.#child;
    if (!pid || this.#code !== undefined) return;
    try {
      if (WINDOWS) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-pid, 'SIGKILL');
    } catch {}
  }

  /** The new output since last time. If it is too long, only gives the last part and says where the full text is. */
  #told() {
    const { size } = statSync(this.#log);
    const from = Math.max(this.#seen, size - MAX_OUTPUT);
    const bytes = Buffer.alloc(size - from);
    const f = openSync(this.#log, 'r');
    readSync(f, bytes, 0, bytes.length, from);
    closeSync(f);
    const cut = from > this.#seen;
    this.#seen = size;
    const text = this.#text.write(bytes);
    return { code: this.#code, text, ...(cut ? { full: this.#log } : {}) };
  }
}

const commands = new Map<number, Command>();
const screen = new Screen();

function command(id: unknown): Command {
  const c = commands.get(Number(id));
  if (!c) throw new Error(tr`There is no command with the number ${String(id)}`);
  return c;
}

/** A piece starting at at; end: that was the last one. */
function piece(path: string, from: number) {
  const { size } = statSync(path);
  const f = openSync(path, 'r');
  try {
    const bytes = Buffer.alloc(Math.max(0, Math.min(PIECE, size - from)));
    const got = readSync(f, bytes, 0, bytes.length, from);
    return { data: bytes.subarray(0, got).toString('base64'), end: from + got >= size || got === 0 };
  } finally {
    closeSync(f);
  }
}

/** Takes a piece. Only gets its real name once complete, so an interruption leaves no half of a file. */
function store(path: string, { data, from, end }: Ask) {
  const part = `${path}.th-part`;
  mkdirSync(dirname(path), { recursive: true });
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(tr`${path} is a directory; include the file name`);
  const f = openSync(part, from ? 'r+' : 'w');
  const bytes = Buffer.from(String(data), 'base64');
  writeSync(f, bytes, 0, bytes.length, Number(from));
  closeSync(f);
  if (!end) return {};
  if (WINDOWS) rmSync(path, { force: true });
  renameSync(part, path);
  return {};
}

const DO: Record<string, (a: Ask) => unknown> = {
  run: async (a) => {
    const n = commands.size + 1;
    const cwd = at(a.cwd ?? '.');
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
      throw new Error(tr`The directory ${cwd} does not exist`);
    const c = new Command(n, String(a.command), cwd);
    commands.set(n, c);
    return { n, ...(await c.wait(Number(a.wait))) };
  },
  more: async (a) => {
    const c = command(a.n);
    if (a.stop) c.stop();
    return { n: a.n, ...(await c.wait(Number(a.wait))) };
  },
  get: (a) => piece(at(a.path), Number(a.from)),
  put: (a) => store(at(a.path), a),
  tools: (a) => screen.tools(a.driver as { command: string; args: string[] }),
  screen: (a) => screen.call(String(a.name), a.input),
};

const answer = (id: unknown, what: object) => process.stdout.write(`${JSON.stringify({ id, ...what })}\n`);

createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const ask = JSON.parse(line) as Ask;
    try {
      answer(ask.id, { ok: await DO[String(ask.do)]?.(ask) });
    } catch (e) {
      answer(ask.id, { error: (e as Error).message });
    }
  })
  .on('close', () => process.exit(0));
