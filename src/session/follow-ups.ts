// What runs in the background without holding up the channel's callback (sending messages, answering commands): errors
// are only logged, and it is waited for before exiting.
import { tr } from '../lang/index.ts';
export class FollowUps {
  readonly #log: (msg: string) => void;
  readonly #running = new Set<Promise<void>>();

  constructor(log: (msg: string) => void) {
    this.#log = log;
  }

  add = (p: Promise<unknown>): void => {
    const tracked: Promise<void> = p
      .then(() => {})
      .catch((e: Error) => this.#log(tr`A background operation failed: ${e.message}`))
      .finally(() => this.#running.delete(tracked));
    this.#running.add(tracked);
  };

  /** Not finished yet. */
  get pending(): Promise<void>[] {
    return [...this.#running];
  }
}
