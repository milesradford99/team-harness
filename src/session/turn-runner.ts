// Gives a command to the agent as a turn: resume the session, prepare the words (turn-input.ts) and the things it needs
// (turn-setup.ts), write the card (turn-progress.ts), and wrap up.
import type { ThreadRef, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { ChatReader, THREAD_CHAT_TOOL } from './chat-reader.ts';
import { startsOver } from './cold-talk.ts';
import { SAYS } from './front-guide.ts';
import type { MyComputers } from './my-computers.ts';
import type { TurnOutput } from './notes.ts';
import { leave, pastTool } from './past-reader.ts';
import type { Topic, Turn } from './store.ts';
import { TurnInput, type TurnInputOptions } from './turn-input.ts';
import { type Result, TurnProgress, type TurnProgressOptions } from './turn-progress.ts';
import { type Role, TurnSetup, type TurnSetupOptions } from './turn-setup.ts';

export interface TurnRunnerOptions extends TurnInputOptions, TurnSetupOptions, TurnProgressOptions {
  /** For which main chat this turn, handed over by the front, is working. */
  chatOf: (turn: Turn) => ThreadRef | undefined;
  /** Whether the turn works on the requester's computer, and the tool to ask for it (D-85, D-95, D-134). */
  computers: Pick<MyComputers, 'of' | 'moved' | 'settle' | 'ask'>;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const number = (v: unknown) => (typeof v === 'number' ? v : undefined);

export class TurnRunner {
  readonly #o: TurnRunnerOptions;
  readonly #input: TurnInput;
  readonly #setup: TurnSetup;
  readonly #progress: TurnProgress;
  readonly #chat: ChatReader;

  constructor(o: TurnRunnerOptions) {
    this.#o = o;
    this.#input = new TurnInput(o);
    this.#setup = new TurnSetup(o);
    this.#progress = new TurnProgress(o);
    this.#chat = new ChatReader(o);
  }

  output = (turn: Turn): TurnOutput => this.#progress.output(turn);

  /** With role it is a turn of the front. */
  async run(turn: Turn, command: string, signal: AbortSignal, role?: Role): Promise<Result> {
    const out = this.output(turn);
    if (role) return this.#ask(turn, command, out, signal, role);
    // The service handles commands like comparing notes itself, without asking the agent (returns undefined).
    const notes = this.#o.computers.moved(turn) ? undefined : this.#o.notes();
    const forAgent = notes ? await notes.command(turn, command, out) : command;
    return forAgent === undefined ? { how: 'ok' } : this.#ask(turn, forAgent, out, signal);
  }

  async #ask(turn: Turn, command: string, out: TurnOutput, signal: AbortSignal, role?: Role): Promise<Result> {
    const { store, bots, attachments, side, computers, chatOf, schedules } = this.#o;
    const executor = bots.of(turn);
    computers.settle(turn);
    const topic = store.topic(turn.threadKey);
    const over = startsOver(topic, executor.lastContext(turn.sessionKey));
    const resume = over ? undefined : this.#resume(turn, topic, out);
    if (over) leave(store, topic);
    const past = role ? undefined : this.#past(turn, resume);
    const start = { turn, topic, resume, over, past: !!past, out, signal };
    const extra = role ? undefined : side.extra(turn, signal);
    const input = await (role ? this.#input.forFront(start, role) : this.#input.forTask(start, command, extra));
    const opening = { turn, topic, prompt: input.text, out };
    const given = await this.#given(opening, extra, past, role, executor, signal);
    const computer = computers.of(turn);
    const model = schedules.model(turn);
    // Others' words started it, so the service refuses every write (D-135). In direct mode nothing can, as on its card.
    const readOnly = !!schedules.reading(turn) && executor.canReadOnly;
    const events = executor.runTurn({
      sessionKey: turn.sessionKey,
      turnId: turn.id,
      commander: turn.commander,
      signal,
      ...(resume && { resume }),
      ...(computer && { computer }),
      ...(model && { model }),
      ...given,
      ...(readOnly && { readOnly }),
      ...(input.system && { supplement: input.system }),
      prompt: input.news + input.text,
    });
    const result = await this.#progress.follow(turn, events, out, role ?? (schedules.quiet(turn) ? SAYS : undefined));
    // This turn has given the context to the agent, and the next one reads on from here. It does not move on if the
    // service crashes midway or it fails before starting: better twice in the next turn than never.
    if (!result.unread) store.setGiven(turn.threadKey, input.cursor, input.given);
    // In a turn that failed or was stopped, files may be half written.
    if (result.how === 'ok' && !signal.aborted) {
      // For one handed over by the front, the finished files are also sent in the main chat, so nobody has to look in
      // the thread.
      for (const fact of await attachments.send(turn, signal, chatOf(turn))) out.warn(fact);
    }
    if (topic?.recycled) store.setRecycled(turn.threadKey, undefined);
    return result;
  }

  #given(
    opening: Parameters<TurnSetup['front']>[0],
    extra: Parameters<TurnSetup['here']>[1],
    past: TurnTool | undefined,
    role: Role | undefined,
    executor: Parameters<TurnSetup['front']>[2],
    signal: AbortSignal,
  ) {
    if (role) return this.#setup.front(opening, role, executor);
    const chat = extra ? undefined : this.#chatTool(opening.turn, signal);
    if (this.#o.computers.moved(opening.turn)) return this.#setup.away(opening.turn, extra, chat);
    // Started by what others wrote: it only looks, so it cannot ask for the owner's computer either (D-135).
    const look = !!this.#o.schedules.reading(opening.turn);
    return this.#setup.here(
      opening,
      extra,
      [chat, past, ...(look ? [] : this.#o.computers.ask(opening.turn))].filter((t): t is TurnTool => !!t),
      look,
    );
  }

  /** For threads without a main chat (topic groups and scheduled runs) to read their own messages. */
  #chatTool(turn: Turn, signal: AbortSignal): TurnTool {
    return {
      ...THREAD_CHAT_TOOL,
      call: ({ keyword, before, message, from }) =>
        this.#chat.read(
          turn.thread,
          { keyword: text(keyword), before: text(before), message: text(message), from: number(from) },
          async (messages) => (await this.#o.attachments.bring(turn, messages, signal)).lines,
        ),
    };
  }

  /** For looking things up in earlier conversations; on a member's computer the records are not here. */
  #past(turn: Turn, resume: string | undefined) {
    const { store, bots, computers } = this.#o;
    return computers.moved(turn) ? undefined : pastTool(store.topic(turn.threadKey), bots.of(turn), resume);
  }

  /**
   * The previous session that can be resumed. If it cannot, a new one starts and gets what was said in the thread from
   * the beginning (INV-05).
   */
  #resume(turn: Turn, topic: Topic | undefined, out: TurnOutput): string | undefined {
    const executor = this.#o.bots.of(turn);
    const id = topic?.agentSessionId;
    if (id && topic.agent !== executor.agent) {
      out.warn(tr`The agent was changed, so the earlier conversation cannot be continued; this is a new session.`);
      return undefined;
    }
    const state = id && executor.transcript(turn.sessionKey, id);
    if (!id || state === 'ok') return id;
    if (state === 'changed')
      this.#o.log(tr`The history of session ${turn.sessionKey} was modified and is not used any more (${id})`);
    out.warn(
      state === 'changed'
        ? tr`The record of the earlier conversation was modified. To be safe it is not used any more, and this is a new session.`
        : tr`The record of the earlier conversation was not found; this is a new session.`,
    );
    return undefined;
  }
}
