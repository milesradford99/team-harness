// Combines several Feishu apps into one channel (D-88): the bot a thread belongs to talks, reads history and fetches
// attachments there, while private cards to a person are all sent by the first bot.
// If the first bot cannot connect, nothing starts; any other bot that cannot connect only affects itself and keeps
// retrying. The set can be replaced while running (D-109).
import type { ChannelHandlers } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { createFeishuChannel, type FeishuApp, type FeishuOptions } from './feishu.ts';
import { FeishuEnds } from './feishu-ends.ts';

const RETRY_MS = 60_000;

export interface FeishuBot extends FeishuOptions {
  /**
   * How other bots refer to it in the same thread. It may be renamed at any time, so it is only asked for when needed.
   */
  name: () => string;
}

export interface FeishuBotsOptions {
  first: FeishuOptions;
  others: FeishuBot[];
}

/** Switches to the prepared one. Call the returned function once no task still talks through the previous bot. */
export type Swap = () => () => void;

export interface FeishuChannels extends FeishuApp {
  /** The other bots that are not connected, by app id. */
  offline(): string[];
  /**
   * Replaces the set of bots (D-109); unchanged ones stay connected. Throws if the first one cannot connect, and then
   * nothing has changed.
   */
  change(o: FeishuBotsOptions): Promise<Swap>;
}

interface Connected {
  app: FeishuApp;
  /** The credentials and settings in use; it only reconnects when they change. */
  key: string;
}

const keyOf = ({ appId, appSecret, domain, stream }: FeishuOptions) =>
  JSON.stringify([appId, appSecret, domain, stream]);

/** One bot other than the first. Keeps retrying until stopped if it cannot connect. */
class Helper implements Connected {
  readonly app: FeishuApp;
  readonly key: string;
  readonly #name: () => string;
  readonly #log: (m: string, level?: 'warn' | 'info') => void;
  #retry: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({ name, ...o }: FeishuBot, log: (m: string, level?: 'warn' | 'info') => void) {
    this.key = keyOf(o);
    this.#name = name;
    this.#log = log;
    this.app = createFeishuChannel({ ...o, log: o.log ?? ((m, level) => log(tr`Bot "${name()}": ${m}`, level)) });
  }

  async start(handlers: ChannelHandlers) {
    try {
      await this.app.start(handlers);
      // Disabled before it managed to connect.
      if (this.#stopped) await this.app.stop();
    } catch (e) {
      // A half-started long connection keeps reconnecting on its own; close it first, or there would be two connections
      // once a retry succeeds.
      await this.app.stop();
      if (this.#stopped) return;
      this.#log(tr`Bot "${this.#name()}" cannot start and will be retried automatically: ${(e as Error).message}`);
      this.#retry = setTimeout(() => void this.start(handlers), RETRY_MS).unref();
    }
  }

  async stop() {
    this.#stopped = true;
    clearTimeout(this.#retry);
    await this.app.stop();
  }
}

type Shared = Pick<FeishuOptions, 'sibling' | 'ends'>;

/** All bots other than the first. */
class Helpers {
  #now: Map<string, Helper>;
  #names: Map<string, () => string>;
  /** Already deleted, but they still speak for their unfinished tasks. */
  readonly #leaving = new Map<string, Helper>();
  readonly #shared: Shared;
  readonly #log: (m: string, level?: 'warn' | 'info') => void;

  constructor(bots: FeishuBot[], shared: Shared, log: (m: string, level?: 'warn' | 'info') => void) {
    this.#shared = shared;
    this.#log = log;
    this.#now = new Map(bots.map((b) => [b.appId, this.#open(b)]));
    this.#names = new Map(bots.map((b) => [b.appId, b.name]));
  }

  #open = (b: FeishuBot) => new Helper({ ...b, bot: b.appId, ...this.#shared }, this.#log);

  get all(): Helper[] {
    return [...this.#now.values()];
  }

  nameOf = (app: string): string | undefined => this.#names.get(app)?.();
  find = (app: string): Helper | undefined => this.#now.get(app) ?? this.#leaving.get(app);
  offline = (): string[] => [...this.#now].flatMap(([app, b]) => (b.app.online() ? [] : [app]));

  /**
   * Switches to this set; unchanged ones stay connected. Call the returned function once no task still talks through
   * the deleted ones.
   */
  change(bots: FeishuBot[], handlers: ChannelHandlers | undefined): () => void {
    const before = this.#now;
    const kept = (b: FeishuBot) => (before.get(b.appId)?.key === keyOf(b) ? before.get(b.appId) : undefined);
    this.#now = new Map(bots.map((b) => [b.appId, kept(b) ?? this.#open(b)]));
    this.#names = new Map(bots.map((b) => [b.appId, b.name]));
    const old = [...before].filter(([app, b]) => this.#now.get(app) !== b);
    // When credentials change, the platform pushes unconfirmed messages from the short disconnected period again.
    for (const [, b] of old) quietly(b.stop(), this.#log);
    const gone = old.filter(([app]) => !this.#now.has(app));
    for (const [app, b] of gone) this.#leaving.set(app, b);
    for (const [app, b] of this.#now) if (handlers && before.get(app) !== b) void b.start(handlers);
    return () => {
      for (const [app, b] of gone) if (this.#leaving.get(app) === b) this.#leaving.delete(app);
    };
  }
}

const quietly = (p: Promise<void>, log: (m: string, level?: 'warn' | 'info') => void) =>
  void p.catch((e: Error) => log(tr`Cannot close the long connection: ${e.message}`));

export function createFeishuBots(o: FeishuBotsOptions): FeishuChannels {
  const log =
    o.first.log ?? ((m: string, level: 'error' | 'warn' | 'info' = 'error') => console[level](`[feishu] ${m}`));
  let one = o.first.appId;
  const sibling = (app: string): string | undefined => (app === one ? first.app.title() : rest.nameOf(app));
  const shared = { sibling, ends: new FeishuEnds(log) };
  const open = (f: FeishuOptions): Connected => ({ app: createFeishuChannel({ ...f, ...shared }), key: keyOf(f) });
  let first = open(o.first);
  const rest = new Helpers(o.others, shared, log);
  let handlers: ChannelHandlers | undefined;

  const of = (bot: string | undefined): FeishuApp => {
    const found = bot ? rest.find(bot) : first;
    if (!found) throw new Error(tr`This bot has been deleted or paused`);
    return found.app;
  };

  /**
   * Connects the new one before closing the old one: if it cannot connect, nothing changes. In the short time both are
   * connected, the session layer removes duplicate messages by id.
   */
  async function renew(f: FeishuOptions): Promise<Connected> {
    if (keyOf(f) === first.key) return first;
    const fresh = open(f);
    try {
      if (handlers) await fresh.app.start(handlers);
      return fresh;
    } catch (e) {
      await fresh.app.stop();
      throw e;
    }
  }

  return {
    name: first.app.name,
    async start(to) {
      handlers = to;
      await first.app.start(to);
      await Promise.all(rest.all.map((b) => b.start(to)));
    },
    async change(next) {
      const fresh = await renew(next.first);
      return () => {
        if (fresh !== first) quietly(first.app.stop(), log);
        first = fresh;
        one = next.first.appId;
        return rest.change(next.others, handlers);
      };
    },
    send: async (t, ...a) => of(t.bot).send(t, ...a),
    show: async (to, ...a) => ('person' in to ? first.app : of(to.bot)).show(to, ...a),
    open: async (card, text) => of(card.bot).open(card, text),
    link: (t) => first.app.link(t),
    space: async (space, bot) => of(bot).space(space),
    supplement: async (space, bot) => of(bot).supplement(space),
    invite: async (space, { people, bots }, by) => {
      const who = { people, bots: bots.flatMap((b) => (b === by ? [] : [b ?? one])) };
      await of(by).invite?.(space, who, by);
    },
    history: async (t, cursor) => of(t.bot).history(t, cursor),
    earlier: async (target, before, cursor) => of(target.bot).earlier(target, before, cursor),
    message: async (target, id) => of(target.bot).message(target, id),
    download: async (a, to, o) => of(o.bot).download(a, to, o),
    sendFile: async (t, ...a) => of(t.bot).sendFile(t, ...a),
    online: () => first.app.online(),
    title: () => first.app.title(),
    // With a single bot there is no need to say which one.
    botName: (bot) => (rest.all.length ? sibling(bot ?? one) : undefined),
    offline: rest.offline,
    async stop() {
      await Promise.all([first.app.stop(), ...rest.all.map((b) => b.stop())]);
    },
  };
}
