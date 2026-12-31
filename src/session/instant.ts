// Commands answered at once, without queueing or the agent: `/whoami`, `/tasks`, and those of `/notes` and `/note …`
// that need no session. For access questions see access.ts.
import type { ChannelAdapter, InboundMessage, NoteBook, TaskPageDesk } from '../contracts/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import { queuedCommand } from './notes.ts';

export interface InstantOptions {
  channel: ChannelAdapter;
  access: TopicAccess;
  /** The current notes and task page; undefined if not connected or not enabled. */
  book: () => NoteBook | undefined;
  taskPage: () => TaskPageDesk | undefined;
}

export class Instant {
  readonly #o: InstantOptions;

  constructor(o: InstantOptions) {
    this.#o = o;
  }

  /** If it is such a command, starts answering and returns when that is done; otherwise returns undefined. */
  answer(msg: InboundMessage): Promise<void> | undefined {
    const text = msg.text.trim();
    if (/^\/whoami$/i.test(text)) return this.#whoami(msg);
    const asked = /^\/tasks(\s+off)?$/i.exec(text);
    if (asked) return this.#taskPage(msg, !!asked[1]);
    return /^\/notes?(\s|$)/i.test(text) && !queuedCommand(text) ? this.#note(msg) : undefined;
  }

  /**
   * `@bot /whoami`: tells the speaker how they and this group are written in the configuration, which is needed for
   * naming admins, enabling groups and granting access. Works in groups that are not enabled, too.
   */
  async #whoami({ sender, thread }: InboundMessage) {
    const { channel, access } = this.#o;
    const text = tr`User: ${sender.name} (${sender.channel}:${sender.id})\nGroup: ${access.group(thread)}`;
    await channel.send(thread, text);
  }

  /** The link is as good as their own login, so it is only given in a private chat. */
  async #taskPage({ sender, thread, text }: InboundMessage, off: boolean) {
    const { channel, access } = this.#o;
    const taskPage = this.#o.taskPage();
    const say = (words: string) => channel.send(thread, words);
    if (!taskPage)
      return say(
        tr`The task page is not enabled. Ask an admin to enable it under "Member task page" in the admin console.`,
      );
    if (!thread.private)
      return say(tr`Send /tasks to the bot in a private chat. The sign-in link can only be sent to you.`);
    if (off) {
      const n = taskPage.leave(sender);
      return say(n ? tr`Signed out of all ${n} ${plural(n, 'device')}.` : tr`No device is signed in.`);
    }
    if (!(await access.refused(thread, sender, text))) await taskPage.invite(sender, thread);
  }

  async #note(msg: InboundMessage) {
    const { channel, access } = this.#o;
    if (await access.refused(msg.thread, msg.sender, msg.text)) return;
    const book = this.#o.book();
    const reply = book
      ? await book
          .command(msg.text, access.group(msg.thread), msg.sender)
          .catch((e: Error) => tr`Cannot run the note command: ${e.message}`)
      : tr`No Harness repository is configured, so notes are not available. Ask an admin to configure one.`;
    if (reply) await channel.send(msg.thread, reply);
  }
}
