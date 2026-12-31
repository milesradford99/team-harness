// The requester's own computers (D-85): where the front may mention them, how one is chosen, connected and
// disconnected, and whether a task runs on one.
// Only in their private chat with the bot; who may use one is decided by computers, no second record is kept here.
import type { ComputerDesk, ComputerInfo, Identity, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import { COMPUTER_TOOLS, type ComputerUse } from './front-guide.ts';
import type { Turn } from './store.ts';
import type { TaskStore } from './task-store.ts';

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class MyComputers {
  readonly #bots: Bots;
  readonly #tasks: TaskStore;
  readonly #sender: () => string | undefined;

  /** sender: which bot sends the private cards, and the first bot's name in the channel. */
  constructor(bots: Bots, tasks: TaskStore, sender: () => string | undefined) {
    this.#bots = bots;
    this.#tasks = tasks;
    this.#sender = sender;
  }

  /** Whether computers can be used in this chat. */
  offered = (turn: Pick<Turn, 'thread'>): boolean => !!turn.thread.private && !!this.#bots.computers(turn);

  /** If they can, how a task uses one: tells the front whether work on both sides has to be split into two tasks. */
  use = (turn: Pick<Turn, 'thread'>): ComputerUse | undefined =>
    this.offered(turn) ? (this.#bots.of(turn).reaches ? 'reaches' : 'moves') : undefined;

  /** The ones the speaker has paired; missing if they cannot be used here. */
  list = (turn: Turn, who: Identity): ComputerInfo[] | undefined =>
    this.offered(turn) ? this.#bots.computers(turn)?.of(who) : undefined;

  /**
   * Which computer the name in the request means. If it does not exist or is not connected, says so for the agent to
   * pass on.
   */
  pick(turn: Turn, who: Identity, name: string): string {
    const mine = this.list(turn, who) ?? [];
    const found = mine.filter((c) => c.name === name);
    const c = found.find((x) => x.online) ?? found[0];
    if (!c) {
      const known = mine.map((x) => `"${x.name}"`).join(', ');
      throw new Error(
        `They have no computer named "${name}". ${known ? `Paired computers: ${known}` : 'They have not paired one yet'}.`,
      );
    }
    if (!c.online)
      throw new Error(
        `"${c.name}" is not connected. Ask them to open "Team Harness" on its desktop, and start the task once it is connected.`,
      );
    return c.id;
  }

  /**
   * The front's extra tools. attended: someone is speaking, it is not a task's notice; did: records what was done, used
   * if it says nothing itself.
   */
  tools(turn: Turn, who: Identity, attended: boolean, did: (what: string) => void): TurnTool[] {
    const desk = this.#bots.computers(turn);
    if (!desk || !this.offered(turn)) return [];
    const call: TurnTool['call'] = async ({ action, computer }) => {
      if (!attended)
        throw new Error('This is a notice from the service. Nobody asked to connect or disconnect a computer.');
      // Cards are all sent by the first bot, so someone talking to another bot has to be told where to look.
      const where = turn.thread.bot
        ? `The bot "${this.#sender() ?? 'the first bot'}" sent the card in its own private chat, not in this one.`
        : '';
      const said =
        action === 'connect'
          ? [desk.connect(who), where].filter(Boolean).join(' ')
          : desk.leave(who, text(computer), action === 'unpair');
      did(said);
      return said;
    };
    return Object.entries(COMPUTER_TOOLS).map(([name, t]) => ({ name, ...t, call }));
  }

  /** Which computer this thread's task runs on; missing if it is the service's own machine. */
  of = (turn: Pick<Turn, 'threadKey'>): string | undefined => this.#tasks.at(turn.threadKey)?.computer;

  /** The whole agent moves to that computer (D-85), instead of staying here and operating it (D-95). */
  moved = (turn: Turn): boolean => !!this.of(turn) && !this.#bots.of(turn).reaches;

  /**
   * Before every turn: whether the computer the task needs is available. If not, it stops; it never runs on the server
   * instead.
   */
  check(turn: Turn): ReturnType<ComputerDesk['check']> {
    const task = this.#tasks.at(turn.threadKey);
    if (!task?.computer) return { ok: true };
    const desk = this.#bots.computers(turn);
    if (!desk)
      return { ok: false, reason: tr`The service does not have "Computers" enabled, so the task cannot continue` };
    const { sessionKey, commander } = turn;
    return desk.check({ sessionKey, title: task.title }, task.computer, commander);
  }
}
