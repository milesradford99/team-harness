// Tasks in a chat are shared by all bots there (D-108): a task belongs to the chat and is run by the bot that started
// it. This file knows what to call the one that runs it, and whether words can be handed to it now.
import type { ChannelAdapter, Identity, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Bots, Of } from './bots.ts';
import { botOfKey } from './thread-key.ts';

export interface TaskBotsOptions {
  channel: Pick<ChannelAdapter, 'botName'>;
  bots: Bots;
  /** Why this person cannot use this bot here right now. */
  refusal: (thread: ThreadRef, who: Identity) => Promise<string | undefined>;
}

export class TaskBots {
  readonly #o: TaskBotsOptions;

  constructor(o: TaskBotsOptions) {
    this.#o = o;
  }

  name = (bot: string | undefined): string => this.#o.channel.botName?.(bot) ?? tr`a removed bot`;

  /** If the conversation key belongs to another bot, its name; missing if it is the same bot as viewer. */
  other = (viewer: string, key: string): string | undefined =>
    botOfKey(viewer) === botOfKey(key) ? undefined : this.name(botOfKey(key));

  /**
   * Why bot from cannot pass words on to bot to for who. Within one bot nothing extra is checked here, as every turn is
   * checked when it starts (access.ts).
   */
  async unreachable(from: ThreadRef, to: ThreadRef, who: Identity): Promise<string | undefined> {
    if (from.bot === to.bot) return undefined;
    if (!this.#o.bots.serves(to))
      return 'the bot that runs it has been deleted or paused, so it cannot continue. To carry on, start a new task';
    const why = await this.#o.refusal(to, who);
    return why && `it is run by the bot "${this.name(to.bot)}", which ${who.name} cannot use now: ${why}`;
  }

  /**
   * Why an agent may not send that task a message or answer for someone when nobody is speaking. One in the sandbox may
   * not command one without: that one can do everything on this machine, and nobody is watching (INV-19).
   * If the mode was changed while running (D-109), it is enough that either the running turn or the ones after it have
   * no sandbox.
   */
  unheard(from: Of, to: Of): string | undefined {
    const { bots } = this.#o;
    const { thread } = to;
    if (from.thread.bot === thread.bot) return undefined;
    if (!bots.serves(thread))
      return 'the bot that runs it has been deleted or paused, so nobody would read the message';
    if (!bots.boxed(from) || (bots.boxed(to) && bots.boxed({ thread }))) return undefined;
    return `it is run by the bot "${this.name(thread.bot)}" directly on the server, and an agent in the sandbox cannot message it`;
  }
}
