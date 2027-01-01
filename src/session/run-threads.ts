// The thread of each run of a scheduled task (D-101): only opened when there is something to say. The session layer
// always uses a thread name of its own; when it first sends something, a line goes to the main chat,
// the thread is opened below it, and the name is replaced with the real thread; when someone speaks there, it is
// replaced back. A run with nothing new leaves no trace in the chat.
import type { Card, ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { sameBot } from './bots.ts';
import type { Run, ScheduleStore } from './schedule-store.ts';

const NAME = /^run:(\d+)$/;
export const runThread = (main: ThreadRef, id: number): ThreadRef => ({
  ...{ space: main.space, thread: `run:${id}` },
  ...sameBot(main),
});

export interface RunThreadsOptions {
  store: ScheduleStore;
  channel: ChannelAdapter;
  /** The line in the main chat, and the first message in the thread. */
  entry: (run: Run) => Card;
  opening: (run: Run) => string;
  log: (msg: string) => void;
}

export class RunThreads implements ChannelAdapter {
  readonly #o: RunThreadsOptions;
  /** A thread being opened: if several messages come at once, only one is opened. */
  readonly #opening = new Map<number, Promise<ThreadRef>>();
  /** Each line is updated one at a time, in order. */
  readonly #last = new Map<number, Promise<void>>();
  readonly name: string;
  readonly botName: ChannelAdapter['botName'];
  readonly invite: ChannelAdapter['invite'];

  constructor(o: RunThreadsOptions) {
    this.#o = o;
    const { channel } = o;
    this.name = channel.name;
    this.botName = channel.botName?.bind(channel);
    this.invite = channel.invite?.bind(channel);
  }

  #run = (t: ThreadRef): Run | undefined => {
    const id = NAME.exec(t.thread)?.[1];
    return id ? this.#o.store.run(Number(id)) : undefined;
  };

  /** Replaces a thread from the channel with the one the session layer uses. */
  inbound(t: ThreadRef): ThreadRef {
    const run = t.thread ? this.#o.store.at(t) : undefined;
    return run ? runThread(run.main, run.id) : t;
  }

  /**
   * Runs with the real thread; opens it first if needed. An ordinary thread runs right away, just as without this
   * layer.
   */
  #in<T>(t: ThreadRef, work: (real: ThreadRef) => Promise<T>): Promise<T> {
    const run = this.#run(t);
    const real = run ? run.topic : t;
    return real ? work(real) : this.#open(run as Run).then(work);
  }

  #open(run: Run): Promise<ThreadRef> {
    const known = this.#opening.get(run.id);
    if (known) return known;
    const opening = this.#start(run).finally(() => this.#opening.delete(run.id));
    this.#opening.set(run.id, opening);
    return opening;
  }

  async #start(run: Run): Promise<ThreadRef> {
    const { store, channel, entry, opening } = this.#o;
    let { ref } = run;
    if (!ref) {
      ref = await channel.show(run.main, entry(run));
      // If the thread could not be opened, the next try opens it below the same line.
      store.setRun(run.id, { ref });
    }
    const topic = { ...(await channel.open({ ...run.main, ref }, opening(run))), ...sameBot(run.main) };
    store.setRun(run.id, { topic });
    this.refresh(run.id);
    return topic;
  }

  /** What the line should say now; only updated if it changed, and ignored if it was never sent. */
  refresh(id: number): Promise<void> {
    const before = this.#last.get(id) ?? Promise.resolve();
    const run = before
      .then(() => this.#show(id))
      .catch((e: Error) => this.#o.log(tr`Cannot update the status of run ${id} of the scheduled task: ${e.message}`))
      .finally(() => {
        if (this.#last.get(id) === run) this.#last.delete(id);
      });
    this.#last.set(id, run);
    return run;
  }

  async #show(id: number) {
    const { store, channel, entry } = this.#o;
    const run = store.run(id);
    if (!run?.ref || !run.topic) return;
    const card = entry(run);
    const shown = `${card.title}\n${card.answer ?? ''}`;
    if (shown === run.shown) return;
    await channel.show(run.main, card, run.ref);
    store.setRun(id, { shown });
  }

  start: ChannelAdapter['start'] = (h) => this.#o.channel.start(h);
  stop = () => this.#o.channel.stop();
  space: ChannelAdapter['space'] = (space, bot) => this.#o.channel.space(space, bot);
  supplement: ChannelAdapter['supplement'] = (space, bot) => this.#o.channel.supplement(space, bot);
  download: ChannelAdapter['download'] = (a, to, o) => this.#o.channel.download(a, to, o);

  send: ChannelAdapter['send'] = (t, text, at) => this.#in(t, (real) => this.#o.channel.send(real, text, at));
  sendFile: ChannelAdapter['sendFile'] = (t, name, data) =>
    this.#in(t, (real) => this.#o.channel.sendFile(real, name, data));
  open: ChannelAdapter['open'] = (card, text) => this.#o.channel.open(card, text);

  show: ChannelAdapter['show'] = (to, { about, ...card }, ref) => {
    // Which thread a card is about: if it is not open yet there is no link, and it is not opened for that.
    const where = about && (this.#run(about) ? this.#run(about)?.topic : about);
    const shown: Card = { ...card, ...(where ? { about: where } : {}) };
    if ('person' in to) return this.#o.channel.show(to, shown, ref);
    return this.#in(to, (real) => this.#o.channel.show(real, shown, ref));
  };

  link: ChannelAdapter['link'] = (t) => {
    const run = this.#run(t);
    if (run) return run.topic && this.#o.channel.link(run.topic);
    return this.#o.channel.link(t);
  };

  history: ChannelAdapter['history'] = async (t, cursor) => {
    const run = this.#run(t);
    // There is no thread yet, so nobody has spoken in it either.
    if (run && !run.topic) return { messages: [], cursor, omitted: 0 };
    return this.#o.channel.history(run?.topic ?? t, cursor);
  };

  earlier: ChannelAdapter['earlier'] = async (t, before, cursor) => {
    const run = this.#run(t);
    if (run && !run.topic) return { messages: [], next: undefined };
    return this.#o.channel.earlier(run?.topic ?? t, before, cursor);
  };

  message: ChannelAdapter['message'] = async (t, id) => {
    const run = this.#run(t);
    if (run && !run.topic) return undefined;
    return this.#o.channel.message(run?.topic ?? t, id);
  };
}
