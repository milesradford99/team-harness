// Starts the process at the port (door-child.ts) and exchanges messages with it. It runs in bubblewrap: the data
// directory, home directory, /run and /tmp are empty, and there are no environment variables (INV-20).
// It exits together with the service, and is started again if it goes away by itself.
import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tr } from '../lang/index.ts';
import { type DoorSetup, MAX_POST, pack, Unpacker } from './wire.ts';

export const DOOR = fileURLToPath(new URL('./door-child.ts', import.meta.url));
/** How long after stopping it is started again, doubled each time. */
const [AGAIN_MS, AGAIN_MAX_MS] = [1000, 60_000];

export interface DoorOptions {
  setup: DoorSetup;
  /** The address people open. */
  host: string;
  /** The arguments for running it in bubblewrap. */
  box: string[];
  /** Gets encrypted content and gives the encrypted answer; undefined if it does not recognize it. */
  answer: (sealed: Uint8Array) => Promise<Uint8Array | undefined>;
  log: (msg: string, level?: 'warn' | 'info') => void;
}

export class Door {
  readonly #o: DoorOptions;
  #child: ChildProcess | undefined;
  #closed = false;
  #again = AGAIN_MS;

  constructor(o: DoorOptions) {
    this.#o = o;
  }

  start() {
    const child = spawn('bwrap', this.#o.box, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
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
      if (this.#closed) return;
      this.#o.log(
        tr`The entry of the task page stopped and starts again in ${this.#again / 1000} seconds: ${said.trim() || tr`unknown reason`}`,
      );
      setTimeout(() => this.#closed || this.start(), this.#again).unref();
      this.#again = Math.min(this.#again * 2, AGAIN_MAX_MS);
    });
    const reader = new Unpacker(MAX_POST, (i, _, body) => {
      if (i === 0) {
        const { host, setup } = this.#o;
        this.#again = AGAIN_MS;
        this.#o.log(tr`The task page is enabled: http://${host}:${setup.port}`, 'info');
      } else void this.#answer(child, i, body);
    });
    child.stdout.on('data', (b: Buffer) => {
      try {
        reader.push(b);
      } catch (e) {
        said = (e as Error).message;
        child.kill('SIGKILL');
      }
    });
    child.stdin.write(pack(0, 0, Buffer.from(JSON.stringify(this.#o.setup))));
  }

  async #answer(child: ChildProcess, i: number, sealed: Buffer) {
    const out = await this.#o
      .answer(sealed)
      .catch((e: Error) => void this.#o.log(tr`Error handling a request of the task page: ${e.message}`));
    // Whatever is not recognized is only said to be unknown, not whether the device does not exist, has expired or the
    // content was changed.
    child.stdin?.write(out ? pack(i, 200, out) : pack(i, 401));
  }

  close() {
    this.#closed = true;
    this.#child?.kill('SIGKILL');
  }
}
