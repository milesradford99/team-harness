// The requester's own computers (D-85, D-134): where they may be used, how one is chosen, connected and disconnected, and
// whether a turn works on one.
// Who may use one is decided by computers, no second record is kept here; this file only says where the request comes
// from.
import type { DatabaseSync } from 'node:sqlite';
import type {
  ChannelAdapter,
  ComputerDesk,
  ComputerInfo,
  ComputerUseFrom,
  Identity,
  TurnTool,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import type { Bots } from './bots.ts';
import { COMPUTER_TOOLS, type ComputerUse } from './front-guide.ts';
import type { ScheduleComputers } from './schedule-computers.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskStore } from './task-store.ts';
import { TopicComputers } from './topic-computers.ts';
import { ASKED, ENDED, FORWARD, numberOf, PAGE, PEER, SCHEDULE, TASK } from './turn-kinds.ts';

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

const MAX_TITLE = 40;
const headOf = (said: string) => {
  const line = said.replace(/\s+/g, ' ').trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE)}…` : line;
};
/** Not from words the requester sent in the chat. */
const NOT_SAID = [PAGE, PEER, SCHEDULE, ASKED, ENDED];

export interface MyComputersOptions {
  bots: Bots;
  tasks: TaskStore;
  store: SessionStore;
  db: DatabaseSync;
  /** The private cards come from the first bot; this says its name in the channel. */
  channel: Pick<ChannelAdapter, 'botName'>;
  scheduling: { computers: Pick<ScheduleComputers, 'computer' | 'agreed'> };
  access: () => Pick<TopicAccess, 'sensitive'>;
}

export class MyComputers {
  readonly #o: MyComputersOptions;
  readonly #bots: Bots;
  /** Threads without a front, where the agent asks for the computer itself. */
  readonly #topics: TopicComputers;

  constructor(o: MyComputersOptions) {
    this.#o = o;
    this.#bots = o.bots;
    this.#topics = new TopicComputers(o.db, o.store);
  }

  /**
   * Whether computers can be used in this chat. Not in groups that can read sensitive repositories: a computer has the
   * whole internet, which those groups do not (D-60).
   */
  offered = (turn: Pick<Turn, 'thread'>): boolean => !!this.#bots.computers(turn) && !this.#o.access().sensitive(turn);

  /** If they can, how a task uses one: tells the front whether work on both sides has to be split into two tasks. */
  use = (turn: Pick<Turn, 'thread'>): ComputerUse | undefined =>
    this.offered(turn) ? (this.#bots.of(turn).reaches ? 'reaches' : 'moves') : undefined;

  /** Whether it is only not connected at the moment; an unpaired one is not away, it is gone. */
  away = (turn: Pick<Turn, 'thread'>, who: Identity, computer: string): boolean =>
    this.#bots
      .computers(turn)
      ?.of(who)
      .find((c) => c.id === computer)?.online === false;

  /** The ones the speaker has paired; missing if they cannot be used here. */
  list = (turn: Pick<Turn, 'thread'>, who: Identity): ComputerInfo[] | undefined =>
    this.offered(turn) ? this.#bots.computers(turn)?.of(who) : undefined;

  /**
   * Which computer the name in the request means. If it does not exist or is not connected, says so for the agent to
   * pass on. later: it only has to be connected when the time comes.
   */
  pick(turn: Pick<Turn, 'thread'>, who: Identity, name: string, later = false): ComputerInfo {
    const mine = this.list(turn, who) ?? [];
    const found = mine.filter((c) => c.name === name);
    const c = found.find((x) => x.online) ?? found[0];
    if (!c) {
      const known = mine.map((x) => `"${x.name}"`).join(', ');
      throw new Error(
        `They have no computer named "${name}". ${known ? `Paired computers: ${known}` : 'They have not paired one yet. They can do that by sending the bot "connect my computer" in a private chat'}.`,
      );
    }
    if (!c.online && !later)
      throw new Error(
        `"${c.name}" is not connected. Ask them to open "Team Harness" on its desktop, and start the task once it is connected.`,
      );
    return c;
  }

  /**
   * The front's extra tools. attended: someone is speaking, it is not a task's notice; did: records what was done, used
   * if it says nothing itself. Only in a private chat: pairing shows a command and digits to one person.
   */
  tools(turn: Turn, who: Identity, attended: boolean, did: (what: string) => void): TurnTool[] {
    const desk = this.#bots.computers(turn);
    if (!desk || !turn.thread.private) return [];
    const call: TurnTool['call'] = async ({ action, computer }) => {
      if (!attended)
        throw new Error('This is a notice from the service. Nobody asked to connect or disconnect a computer.');
      // Cards are all sent by the first bot, so someone talking to another bot has to be told where to look.
      const where = turn.thread.bot
        ? `The bot "${this.#o.channel.botName?.() ?? 'the first bot'}" sent the card in its own private chat, not in this one.`
        : '';
      const said =
        action === 'connect'
          ? [desk.connect(who), where].filter(Boolean).join(' ')
          : action === 'ask_again'
            ? desk.withdraw(who, text(computer))
            : desk.leave(who, text(computer), action === 'unpair');
      did(said);
      return said;
    };
    return Object.entries(COMPUTER_TOOLS).map(([name, t]) => ({ name, ...t, call }));
  }

  /** Which computer this turn works on; missing if it is the service's own machine. */
  of(turn: Turn): string | undefined {
    const { tasks, scheduling } = this.#o;
    const task = tasks.at(turn.threadKey);
    if (task) return task.computer;
    return scheduling.computers.computer(turn.threadKey) ?? this.#topics.of(turn, this.#bots.computers(turn));
  }

  /** The whole agent moves to that computer (D-85), instead of staying here and operating it (D-95). */
  moved = (turn: Turn): boolean => !!this.of(turn) && !this.#bots.of(turn).reaches;

  /** The turn is about to be prepared: if the whole agent moves with the thread, it starts over on the computer. */
  settle(turn: Turn) {
    if (this.moved(turn)) this.#topics.move(turn.threadKey);
  }

  /** The tool for a thread without a front; missing where computers cannot be used, and once the agent is on one. */
  ask(turn: Turn): TurnTool[] {
    const { tasks, scheduling } = this.#o;
    if (!this.offered(turn) || tasks.at(turn.threadKey) || scheduling.computers.computer(turn.threadKey)) return [];
    const who = turn.commander;
    return [this.#topics.tool(turn, (name) => this.pick(turn, who, name ?? this.#only(turn, who)), this.use(turn))];
  }

  #only(turn: Turn, who: Identity): string {
    const mine = this.list(turn, who) ?? [];
    if (mine.length > 1)
      throw new Error(`They have several computers: ${mine.map((c) => `"${c.name}"`).join(', ')}. Say which one.`);
    return mine[0]?.name ?? '';
  }

  /**
   * Before every turn: whether the computer it needs is available. If not, it stops; it never runs on the server
   * instead.
   */
  check(turn: Turn): ReturnType<ComputerDesk['check']> {
    const { tasks, store } = this.#o;
    const computer = this.of(turn);
    if (!computer) return { ok: true };
    const desk = this.#bots.computers(turn);
    if (!desk)
      return { ok: false, reason: tr`The service does not have "Computers" enabled, so the task cannot continue` };
    if (!this.offered(turn))
      return {
        ok: false,
        reason: tr`Members' computers cannot be used in a group that can read sensitive repositories, so the task cannot continue`,
      };
    const { sessionKey, threadKey, commander } = turn;
    const title = tasks.at(threadKey)?.title ?? headOf(store.turn(turn.replyId)?.prompt ?? turn.prompt);
    const r = desk.check({ sessionKey, title, from: this.#from(turn) }, computer, commander);
    // Declined, or not available: the thread goes on without it.
    if (!r.ok && !r.notice) this.#topics.drop(threadKey);
    return r;
  }

  #from(turn: Turn): ComputerUseFrom {
    if (this.#o.scheduling.computers.agreed(turn)) return 'agreed';
    if (!turn.thread.private) return 'shared';
    return this.#said(turn) ? 'private' : 'unheard';
  }

  /** Whether it goes back to words the requester sent in the chat: a passed on one is as good as where it came from. */
  #said(turn: Turn): boolean {
    const { store, tasks } = this.#o;
    if (NOT_SAID.some((k) => turn.messageId.startsWith(k))) return false;
    if (turn.messageId.startsWith(TASK) && tasks.at(turn.threadKey)?.unheard) return false;
    const before = [numberOf(turn, FORWARD), turn.replyId === turn.id ? undefined : turn.replyId];
    return before.every((id) => {
      const t = id === undefined ? undefined : store.turn(id);
      return !t || this.#said(t);
    });
  }
}
