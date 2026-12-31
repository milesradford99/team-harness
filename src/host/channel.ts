// The conversation with the service (protocol.ts): starts `team-harness outside` in the virtual machine and starts it
// again when it ends.
import type { ChildProcess } from 'node:child_process';
import { type FromHost, type FromService, lines } from './protocol.ts';

const [AGAIN_MS, AGAIN_MAX_MS] = [1000, 30_000];
/** The service says something at least every 10 seconds. */
const SILENCE_MS = 45_000;

export interface ChannelOptions {
  open: () => ChildProcess;
  heard: (said: FromService) => void;
  log: (text: string) => void;
}

export class Channel {
  readonly #o: ChannelOptions;
  #child: ChildProcess | undefined;
  #closed = false;
  #wait = AGAIN_MS;
  #said = '';

  constructor(o: ChannelOptions) {
    this.#o = o;
  }

  start() {
    const child = this.#o.open();
    this.#child = child;
    let [silent, problem, over] = [setTimeout(() => child.kill('SIGKILL'), SILENCE_MS), '', false];
    const read = lines(
      (text) => {
        silent.refresh();
        let said: FromService;
        try {
          said = JSON.parse(text);
        } catch {
          // Login messages of the system, for example.
          return;
        }
        if (typeof said?.protocol !== 'number') return;
        this.#wait = AGAIN_MS;
        this.#said = '';
        this.#o.heard(said);
      },
      () => child.kill('SIGKILL'),
    );
    child.stdout?.on('data', read);
    child.stderr?.on('data', (b) => {
      problem = (problem + b).slice(-1000);
    });
    child.stdin?.on('error', () => {});
    const end = (why: string) => {
      clearTimeout(silent);
      if (over) return;
      over = true;
      if (this.#closed) return;
      if (why && why !== this.#said) this.#o.log(why);
      this.#said = why;
      setTimeout(() => this.#closed || this.start(), this.#wait);
      this.#wait = Math.min(this.#wait * 2, AGAIN_MAX_MS);
    };
    child.once('error', (e) => end(e.message));
    child.once('close', () => end(problem.trim().split('\n').at(-1) ?? ''));
  }

  tell(said: FromHost) {
    this.#child?.stdin?.write(`${JSON.stringify(said)}\n`);
  }

  close() {
    this.#closed = true;
    this.#child?.kill();
  }
}
