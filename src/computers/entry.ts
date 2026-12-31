// Starts the entry process (entry-child.ts) and exchanges messages with it. It runs in bubblewrap: the data directory,
// home directory, /run and /tmp are empty,
// there are no environment variables, and it can only use its own program files and the two ports it listens on
// (INV-18). It exits together with the service, and is started again if it goes away by itself.
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tr } from '../lang/index.ts';
import { isInside, listenAt } from './address.ts';
import { type Certified, certify } from './certificate.ts';
import type { EntrySetup } from './entry-child.ts';
import { encode, FrameReader, type Head, pieces } from './frames.ts';
import type { Reply, Request } from './pairing.ts';

const CHILD = fileURLToPath(new URL('./entry-child.ts', import.meta.url));
/** How long after stopping it is started again, doubled each time. */
const [AGAIN_MS, AGAIN_MAX_MS] = [1000, 60_000];

/** Whether this entry can be opened now; if not, says why. */
export function entryProblem(host: string): string | undefined {
  if (!isInside(host))
    return tr`${host} is not an internal address; the entry for computers can only listen on internal addresses`;
  return undefined;
}

/**
 * The command for running the file child in bubblewrap: it only sees the directory it is in. The entry of the task page
 * uses this too (D-96).
 */
export function boxed(child: string, dataDir: string): string[] {
  return [
    ...['--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session', '--cap-drop', 'ALL'],
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'],
    ...['--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', homedir(), '--tmpfs', dataDir],
    ...[process.execPath, dirname(child)].flatMap((p) => ['--ro-bind', p, p]),
    ...['--chdir', '/', process.execPath, '--disable-warning=ExperimentalWarning', child],
  ];
}

export interface EntryEvents {
  /**
   * Every time it comes up, also after a restart, it has to be told the list of who may come in and the port for
   * pairing again.
   */
  ready: [];
  open: [c: number, fingerprint: string];
  data: [c: number, body: Buffer];
  close: [c: number];
  http: [request: Request, reply: Reply];
  /** The other side disconnected without waiting for the answer. */
  gone: [i: number];
}

export class Entry extends EventEmitter<EntryEvents> {
  readonly #o: { dataDir: string; setup: EntrySetup; log: (msg: string) => void };
  #child: ChildProcess | undefined;
  #open = new Set<number>();
  #closed = false;
  #again = AGAIN_MS;

  constructor(o: { dataDir: string; setup: EntrySetup; log: (msg: string) => void }) {
    super();
    this.#o = o;
    const problem = entryProblem(o.setup.host);
    if (problem) throw new Error(problem);
  }

  start() {
    const { dataDir, setup, log } = this.#o;
    const child = spawn('bwrap', boxed(CHILD, dataDir), { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child = child;
    let said = '';
    child.stderr.on('data', (b: Buffer) => {
      said = (said + b).slice(-2000);
    });
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      said = e.message;
    });
    child.on('close', () => {
      for (const c of this.#open) this.emit('close', c);
      this.#open.clear();
      if (this.#closed) return;
      log(
        tr`The entry for computers stopped and starts again in ${this.#again / 1000} seconds: ${said.trim() || tr`unknown reason`}`,
      );
      setTimeout(() => this.#closed || this.start(), this.#again).unref();
      this.#again = Math.min(this.#again * 2, AGAIN_MAX_MS);
    });
    const reader = new FrameReader((head, body) => this.#receive(head, body));
    child.stdout.on('data', (b: Buffer) => {
      try {
        reader.push(b);
      } catch (e) {
        said = (e as Error).message;
        child.kill('SIGKILL');
      }
    });
    this.#tell({ t: 'setup', setup: { ...setup, host: listenAt(setup.host) } });
  }

  allow = (certs: string[]) => this.#tell({ t: 'allow', certs });
  pairing = (open: boolean) => this.#tell({ t: 'pairing', open });
  drop = (c: number) => this.#tell({ t: 'drop', c });

  write(c: number, bytes: Buffer) {
    for (const p of pieces(bytes)) this.#tell({ t: 'data', c }, p);
  }

  close() {
    this.#closed = true;
    this.#child?.kill('SIGKILL');
  }

  #tell(head: Head, body?: Uint8Array) {
    this.#child?.stdin?.write(encode(head, body));
  }

  #receive(head: Head, body: Buffer) {
    const c = Number(head.c);
    if (head.t === 'ready') this.emit('ready');
    if (head.t === 'open') {
      this.#open.add(c);
      this.#again = AGAIN_MS;
      this.emit('open', c, String(head.fingerprint));
    }
    if (head.t === 'data') this.emit('data', c, body);
    if (head.t === 'close' && this.#open.delete(c)) this.emit('close', c);
    if (head.t === 'gone') this.emit('gone', Number(head.i));
    if (head.t !== 'http') return;
    const reply = (status: number, text: string) => {
      const all = [...pieces(Buffer.from(text))];
      if (!all.length) all.push(Buffer.alloc(0));
      for (const [n, p] of all.entries()) this.#tell({ t: 'reply', i: head.i, status, end: n === all.length - 1 }, p);
    };
    this.emit('http', { i: Number(head.i), method: String(head.method), path: String(head.path), body }, reply);
  }
}

/**
 * The service's own certificate, generated when this is enabled for the first time. After replacing it, every paired
 * computer has to be paired again.
 */
export function ownIdentity(dataDir: string): Certified {
  const dir = join(dataDir, 'computers');
  const file = join(dir, 'identity.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Certified;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const made = certify('Team Harness');
  writeFileSync(file, JSON.stringify(made), { mode: 0o600, flag: 'wx' });
  chmodSync(file, 0o600);
  return made;
}
