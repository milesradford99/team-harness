// The position of the latest message in each thread. Thread links include it so that they open at the latest message.
// Feishu numbers replies in a thread from 0, and the first message is -1;
// a link with -1 opens at the top. All bots share one instance: private cards are all sent by the first bot but may be
// about another bot's thread (D-88).
import type { ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { FeishuApi } from './feishu-api.ts';
import { isPlain } from './feishu-places.ts';

/** When the latest position is unknown, open at the top of the thread. */
const TOP = -1;

interface End {
  at: number;
  /** There are new messages in the thread since it was last asked. */
  moved: boolean;
  asking: Promise<void> | undefined;
}

export class FeishuEnds {
  readonly #apis = new Map<string | undefined, FeishuApi>();
  readonly #ends = new Map<string, End>();
  readonly #log: (msg: string) => void;

  constructor(log: (msg: string) => void) {
    this.#log = log;
  }

  /** A bot asks about its own threads: other bots may not be in that group. */
  join(bot: string | undefined, api: FeishuApi): this {
    this.#apis.set(bot, api);
    return this;
  }

  /** The thread has more messages; ask again when it is needed next. */
  moved(thread: string) {
    const end = this.#ends.get(thread);
    if (end) end.moved = true;
  }

  /** The position from last time, without asking. */
  known = (t: ThreadRef | undefined): number => (t && this.#ends.get(t.thread)?.at) ?? TOP;

  /**
   * If asking fails, uses the last known position and asks again when there are new messages, so that cards are not
   * held up.
   */
  async find(t: ThreadRef | undefined, again = true): Promise<number> {
    const api = this.#apis.get(t?.bot);
    if (!api || !t?.thread || isPlain(t.thread)) return TOP;
    let end = this.#ends.get(t.thread);
    if (!end || end.moved) {
      end = { at: this.known(t), moved: false, asking: undefined };
      this.#ends.set(t.thread, end);
      end.asking = this.#ask(api, t.thread, end);
    }
    await end.asking;
    // If a message arrived while asking, asks once more; only once, even if messages keep coming.
    if (again && end.moved) return this.find(t, false);
    return end.at;
  }

  async #ask(api: FeishuApi, thread: string, end: End) {
    try {
      end.at = (await api.lastPosition(thread)) ?? end.at;
    } catch (e) {
      this.#log(
        tr`Cannot get the position of the latest message in the thread; the link will not open at it: ${(e as Error).message}`,
      );
    }
  }
}
