// Whether the pull request in a result has been merged (D-96): once merged or closed, the matter is settled without
// anyone clicking.
import type { ChangeRef, ChangeState, ChangeWatcher, ThreadRef } from '../contracts/index.ts';

/** How often to look at an open one again; merged and closed ones are not looked at again. */
const FRESH_MS = 60_000;
/** If the platform is slow the list does not wait: it shows "has a result" for now and sorts it on the next refresh. */
const WAIT_MS = 2000;

export interface InboxChangesOptions {
  watcher: ChangeWatcher;
  canRead: (thread: ThreadRef, ref: ChangeRef['ref']) => boolean;
}

export class InboxChanges {
  readonly #o: InboxChangesOptions;
  readonly #known = new Map<string, { at: number; state?: ChangeState; looking?: Promise<void> }>();

  constructor(o: InboxChangesOptions) {
    this.#o = o;
  }

  /**
   * began: when the task started. A pull request older than the task is someone else's that the agent mentioned, not
   * one opened by this task.
   */
  async look(url: string, thread: ThreadRef, began: number): Promise<ChangeState | undefined> {
    const change = this.#o.watcher.find(url);
    if (!change || !this.#o.canRead(thread, change.ref)) return undefined;
    const known = this.#known.get(url) ?? { at: 0 };
    this.#known.set(url, known);
    const settled = known.state && known.state.state !== 'open';
    if (!settled && Date.now() - known.at > FRESH_MS) {
      known.looking ??= this.#o.watcher
        .look(change)
        .then((state) => void Object.assign(known, { state }))
        .catch(() => {})
        .finally(() => {
          known.at = Date.now();
          delete known.looking;
        });
      if (!known.state) await Promise.race([known.looking, new Promise((r) => setTimeout(r, WAIT_MS).unref())]);
    }
    const { state } = known;
    return state?.createdAt && state.createdAt >= began ? state : undefined;
  }
}
