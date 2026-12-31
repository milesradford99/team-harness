// What the requester adds while a turn is running (D-70). The session layer puts messages in at any time; the agent's
// driver takes them once it is ready and reports each one it has read. Whatever is unread when the turn ends stays with
// the session layer, which starts another turn for it.
import type { Addition, TurnEvent } from '../contracts/index.ts';

export class Additions {
  readonly #unread = new Map<string, Addition>();
  #deliver: ((a: Addition) => void) | undefined;
  #closed = false;

  /** Accepts a message. Returns false if the turn is wrapping up and will not read any more. */
  push(a: Addition): boolean {
    if (this.#closed) return false;
    this.#unread.set(a.id, a);
    this.#deliver?.(a);
    return true;
  }

  /**
   * The driver can now pass messages to the agent. Earlier ones go first; when the turn starts over in a new session,
   * unread ones are sent again.
   */
  open(deliver: (a: Addition) => void) {
    this.#deliver = deliver;
    this.#closed = false;
    for (const a of this.#unread.values()) deliver(a);
  }

  /** The agent has read one that matches. Each is reported only once. */
  *read(is: (a: Addition) => boolean): Generator<TurnEvent> {
    const a = [...this.#unread.values()].find(is);
    if (!a) return;
    this.#unread.delete(a.id);
    yield { type: 'heard', id: a.id };
  }

  get waiting(): boolean {
    return this.#unread.size > 0;
  }

  close() {
    this.#closed = true;
  }
}
