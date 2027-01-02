// When a scheduled task moves or gets another bot (D-101, D-107): whether the group can be used now; if the bot is not
// in it, it is added; only once everything worked is it enabled.
import type { AccessDesk, ChannelAdapter, Identity, SpaceInfo, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Schedule } from './schedule-store.ts';
import { triggerOf } from './schedule-time.ts';

export interface ScheduleRoomsOptions {
  desk: AccessDesk;
  group: (thread: ThreadRef) => string;
  channel: ChannelAdapter;
  /** The numbers of all bots; the first one is undefined. */
  bots: () => (string | undefined)[];
}

/**
 * The group as it is now: by is a bot that is in it and adds people; bot is the one to run there; enable means it is
 * not enabled in this group yet.
 */
export interface Room {
  space: string;
  /** What to call this group, used in reasons. */
  name: string;
  info: SpaceInfo;
  by: string | undefined;
  bot: string | undefined;
  enable: boolean;
}

/** It failed; the reason is for the admin. */
export class Trouble extends Error {}

/** One that waits for messages listens to one group through one bot, and the sender is only known there (D-135). */
export function stays(s: Schedule) {
  if (s.spec && triggerOf(s.spec.when))
    throw new Trouble(
      tr`It runs for messages in this group that its bot receives, so it cannot be moved or given another bot. ${s.owner.name} can set up a new one there instead`,
    );
}

export class ScheduleRooms {
  readonly #o: ScheduleRoomsOptions;

  constructor(o: ScheduleRoomsOptions) {
    this.#o = o;
  }

  /** Whether bot can run owner's task in this group; if not, throws the reason and changes nothing. */
  async check(space: string, name: string, owner: Identity, bot: string | undefined): Promise<Room> {
    const { desk, group } = this.#o;
    const key = group({ space, thread: '' });
    const found = await this.#look(space, name, bot);
    const r = desk.room(key, found.info, owner, bot);
    // If all that is missing is enabling this bot in the group, it is enabled after being added; the admin's click
    // means it should work there.
    const enable = !r.ok && !!r.notice && !!bot && desk.host(key, bot);
    if (!r.ok && !enable) throw new Trouble(tr`It is not possible to use ${name} right now: ${r.reason}`);
    return { space, name, bot, enable, ...found };
  }

  /**
   * Asks a bot that is in the group: the one to be used may not be, and one that is not in it can neither see the group
   * nor add people.
   */
  async #look(space: string, name: string, first: string | undefined): Promise<Pick<Room, 'info' | 'by'>> {
    const { channel, bots } = this.#o;
    for (const by of new Set([first, ...bots()])) {
      const info = await channel.space(space, by).catch(() => undefined);
      if (info) return { info, by };
    }
    throw new Trouble(tr`Cannot read the information of ${name}. Check that a bot is in the group`);
  }

  /**
   * The missing bot, and those of people, are added; it is only enabled once everything worked. With allowEnable false,
   * the group's setting is not changed silently.
   */
  async bring({ space, name, by, bot, enable }: Room, people: Identity[] = [], allowEnable = true) {
    const { channel, desk, group } = this.#o;
    if (enable && !allowEnable)
      throw new Trouble(
        tr`This bot is not enabled in ${name} yet. Confirm enabling it in the admin console and try again`,
      );
    const bots = by === bot ? [] : [bot];
    if (people.length || bots.length) {
      const who = [...people.map((p) => p.name), ...(bots.length ? [tr`the bot`] : [])].join(tr` and `);
      if (!channel.invite) throw new Trouble(tr`Add ${who} to ${name} by hand first`);
      const keys = people.map((p) => `${p.channel}:${p.id}`);
      await channel.invite(space, { people: keys, bots }, by).catch((e: Error) => {
        const what = people.length ? tr`the person who scheduled it or the bot` : tr`the bot`;
        throw new Trouble(tr`Cannot add ${what} to ${name}: ${e.message.replace(/[。.]$/, '')}`);
      });
    }
    if (enable && bot) desk.host(group({ space, thread: '' }), bot, `cli:${tr`admin console`}`);
  }
}
