// Using the requester's computer in a thread without a front, such as those of topic groups (D-134): nobody chose it when
// the thread started, so its agent asks with a tool. The next turn then waits for the owner to confirm, for this thread
// only.
// A direct agent stays here and reaches the computer only in its owner's turns, so the others can go on as usual. In the
// sandbox the whole agent moves there for good, so only its owner can continue the thread.
import type { DatabaseSync } from 'node:sqlite';
import type { ComputerDesk, ComputerInfo, TurnTool } from '../contracts/index.ts';
import { type ComputerUse, USE_COMPUTER } from './front-guide.ts';
import { sameOne } from './running.ts';
import type { SessionStore, Turn } from './store.ts';
import { COMPUTER } from './turn-kinds.ts';

/** How many of the latest messages are looked at for other people. */
const MAX_WORDS = 200;

export class TopicComputers {
  readonly #db: DatabaseSync;
  readonly #store: SessionStore;

  constructor(db: DatabaseSync, store: SessionStore) {
    this.#db = db;
    this.#store = store;
    db.exec(`CREATE TABLE IF NOT EXISTS topic_computers (
      thread_key TEXT PRIMARY KEY, computer TEXT NOT NULL, moved INTEGER NOT NULL DEFAULT 0
    )`);
  }

  #get(threadKey: string) {
    const r = this.#db.prepare('SELECT computer, moved FROM topic_computers WHERE thread_key = ?').get(threadKey);
    return r && { computer: String(r.computer), moved: !!r.moved };
  }

  /** Which computer this turn works on. Only the turn that asks for it waits for a confirmation; others go on here. */
  of(turn: Turn, desk: ComputerDesk | undefined): string | undefined {
    const t = this.#get(turn.threadKey);
    if (!t) return undefined;
    const uses =
      t.moved ||
      turn.messageId.startsWith(COMPUTER) ||
      desk?.confirmed(turn.sessionKey, t.computer, turn.commander) === true;
    return uses ? t.computer : undefined;
  }

  /** The whole agent goes to the computer: the conversation starts over there, once, with what was said in the thread so far. */
  move(threadKey: string) {
    const done = this.#db
      .prepare('UPDATE topic_computers SET moved = 1 WHERE thread_key = ? AND moved = 0')
      .run(threadKey);
    const fresh = 'claude_session_id = NULL, agent = NULL, history_cursor = NULL';
    if (done.changes) this.#db.prepare(`UPDATE topics SET ${fresh} WHERE thread_key = ?`).run(threadKey);
  }

  /** It was not allowed or is not available. A conversation that is already there stays there. */
  drop(threadKey: string) {
    this.#db.prepare('DELETE FROM topic_computers WHERE thread_key = ? AND moved = 0').run(threadKey);
  }

  tool(turn: Turn, pick: (name: string | undefined) => ComputerInfo, use: ComputerUse | undefined): TurnTool {
    const call: TurnTool['call'] = async ({ computer }) => {
      const { threadKey, commander } = turn;
      const c = pick(typeof computer === 'string' && computer.trim() ? computer.trim() : undefined);
      const others = this.#store.words(threadKey, MAX_WORDS).some((t) => !sameOne(t.commander, commander));
      if (use === 'moves' && others)
        throw new Error(
          'Other people have given commands in this thread, and they could not continue it once it runs on the computer. Ask the user to start a new thread for this.',
        );
      this.#db
        .prepare('INSERT OR REPLACE INTO topic_computers (thread_key, computer) VALUES (?, ?)')
        .run(threadKey, c.id);
      const said = this.#store.turn(turn.replyId)?.prompt ?? turn.prompt;
      this.#store.follow(turn, `${COMPUTER}${turn.id}`, usingNow(c.name, said));
      return `Asked. When this round ends, ${commander.name} gets a card in a private chat to allow "${c.name}" for this thread. Once they do, a new round starts that can use the computer. End this round now and tell them in one sentence to confirm on that card.`;
    };
    return { name: 'use_computer', ...USE_COMPUTER, call };
  }
}

const usingNow = (name: string, said: string) =>
  `(Team Harness) The requester allowed this thread to use their computer "${name}", and you can use it from now on. Do what they asked for:\n\n${said}`;
