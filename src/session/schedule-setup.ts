// What admins click in the admin console (D-107): run once now, change the bot, choose a model.
// Where it runs and which bot runs it are independent: a group task, or a private one moved to the team group, needs no
// private chat when the bot changes; one that runs in a private chat asks the person for a message if there is none
// yet, and continues by itself once it arrives.
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { ScheduleNotifier } from './schedule-notify.ts';
import { isPrivateDest, scheduleBot, scheduleDest } from './schedule-place.ts';
import { type ScheduleRooms, stays, Trouble } from './schedule-rooms.ts';
import { type Schedule, type ScheduleStore, whyNoRunFor } from './schedule-store.ts';
import type { Wish } from './schedule-wishes.ts';
import type { Schedules } from './schedules.ts';

export interface ScheduleSetupOptions {
  store: ScheduleStore;
  db: DatabaseSync;
  schedules: Schedules;
  rooms: ScheduleRooms;
  notifier: ScheduleNotifier;
  channel: { botName?: ((bot?: string) => string | undefined) | undefined };
  bots: { all: () => (string | undefined)[] };
  /** Why they cannot use the bot in this chat now (TopicAccess.refusal). */
  refusal: (thread: ThreadRef, who: Identity) => Promise<string | undefined>;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

/** Private chats with different bots are different chats; it is looked up from what they said before. */
export function privateWith(db: DatabaseSync, who: Identity, bot: string | undefined): ThreadRef | undefined {
  const r = db
    .prepare(
      `SELECT thread_json FROM turns
       WHERE json_extract(thread_json, '$.private') AND COALESCE(json_extract(thread_json, '$.bot'), '') = ?
         AND json_extract(commander_json, '$.channel') = ? AND json_extract(commander_json, '$.id') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(bot ?? '', who.channel, who.id);
  return r && (JSON.parse(String(r.thread_json)) as ThreadRef);
}

export class ScheduleSetup {
  readonly #o: ScheduleSetupOptions;

  constructor(o: ScheduleSetupOptions) {
    this.#o = o;
  }

  async handle(s: Schedule, w: Wish) {
    const { store, log } = this.#o;
    try {
      if (w.what === 'run') this.#run(s, w.by);
      else if (w.what === 'model') this.#model(s, w);
      else if (!(await this.#bot(s, w))) return;
      store.granted(s.id, w.what);
    } catch (e) {
      store.hold(s.id, w.what, (e as Error).message);
      if (!(e instanceof Trouble))
        log(tr`The admin console's action ${w.what} on the scheduled task ${s.id} failed: ${(e as Error).message}`);
    }
  }

  /** An admin withdraws a change of bot that is waiting for a private chat. */
  cancel(s: Schedule, w: Wish) {
    if (!w.asked) return;
    const name = this.#o.channel.botName?.(w.bot) ?? tr`the new bot`;
    this.#o.notifier.closeNeedDm(
      s,
      w.bot,
      tr`The change of bot was canceled`,
      [tr`The admin canceled the change to "${name}".`],
      'info',
    );
  }

  /** When moving back to a private chat, finds the one with the current bot. */
  async resolvePrivate(s: Schedule, bot: string | undefined): Promise<ThreadRef> {
    const dm = this.#findDm(s, bot);
    if (!dm) {
      const name = this.#o.channel.botName?.(bot) ?? tr`the current bot`;
      throw new Trouble(
        tr`${s.owner.name} has not talked to "${name}" in a private chat yet. Ask them to send it a message first, then move it back`,
      );
    }
    const why = await this.#o.refusal(dm, s.owner);
    if (why) throw new Trouble(tr`${s.owner.name} cannot use this bot in a private chat: ${why.replace(/[。.]$/, '')}`);
    return dm;
  }

  #findDm(s: Schedule, bot: string | undefined): ThreadRef | undefined {
    const its = bot ? { bot } : {};
    if (s.home.private && s.home.bot === bot) return { space: s.home.space, thread: '', private: true, ...its };
    if (s.dm?.private && s.dm.bot === bot) return { space: s.dm.space, thread: '', private: true, ...its };
    const found = privateWith(this.#o.db, s.owner, bot);
    return found ? { space: found.space, thread: '', private: true, ...its } : undefined;
  }

  #run(s: Schedule, by: string) {
    const { store, notifier } = this.#o;
    const why = whyNoRunFor(s, !!store.current(s.id));
    if (why) throw new Trouble(why);
    store.set(s.id, { runFirst: true });
    notifier.tellOwner(s, 'run', tr`About to run once`, [
      tr`${by} started it in the admin console. The regular plan is not affected.`,
    ]);
  }

  #model(s: Schedule, { by, model }: Wish) {
    const updated = this.#o.store.set(s.id, { model });
    const now = model ? tr`every future run uses ${model.name}` : tr`every future run uses the bot's model`;
    this.#o.notifier.tellOwner(updated, 'model', tr`Model changed`, [
      tr`${by} changed it in the admin console; ${now}.`,
    ]);
  }

  /**
   * Returns { ready: true, dm? } if it can be switched; ready: false means it is waiting for the person to send the new
   * bot a message.
   */
  async #prepareDest(s: Schedule, w: Wish, name: string): Promise<{ ready: boolean; dm?: ThreadRef }> {
    const { store, rooms, notifier, refusal } = this.#o;
    const { by, bot } = w;
    if (isPrivateDest(s)) {
      const dm = this.#findDm(s, bot);
      if (!dm) {
        if (w.state === 'waiting') return { ready: false };
        const sent = await notifier.askDm(s, bot, name, by);
        const msg = sent
          ? tr`Waiting for ${s.owner.name} to send "${name}" a message; it then completes by itself`
          : tr`This scheduled task runs in a private chat, but ${s.owner.name} has not talked to "${name}" yet and could not be notified. Ask them to send it a message first`;
        store.hold(s.id, 'bot', msg, sent);
        return { ready: false };
      }
      const why = await refusal(dm, s.owner);
      if (why)
        throw new Trouble(tr`${s.owner.name} cannot use this bot in a private chat: ${why.replace(/[。.]$/, '')}`);
      return { ready: true, dm };
    }
    // A group task, or one moved to the team group: only checks the group it runs in and adds the bot; no private chat
    // needed.
    const dest = scheduleDest(s);
    const room = await rooms.check(
      dest.space,
      s.movedTo ? tr`the team group` : tr`the group it was scheduled in`,
      s.owner,
      bot,
    );
    await rooms.bring(room, [], w.allowEnable ?? true);
    return { ready: true };
  }

  /** Returns true when complete, false while waiting for the person to send the new bot a message. */
  async #bot(s: Schedule, w: Wish): Promise<boolean> {
    const { store, schedules, bots, channel, notifier } = this.#o;
    const { by, bot } = w;
    if (scheduleBot(s) === bot) return true;
    stays(s);
    if (!bots.all().includes(bot))
      throw new Trouble(tr`This bot was deleted, or was just added and is not in effect yet`);
    const name = channel.botName?.(bot) ?? tr`another bot`;
    const prep = await this.#prepareDest(s, w, name);
    if (!prep.ready) return false;
    if (store.get(s.id)?.state === 'deleted') return true;
    const hadModel = s.model?.name;
    const now = store.set(s.id, { runBot: bot ?? null, ...(prep.dm ? { dm: prep.dm } : {}), model: w.model });
    if (w.asked)
      notifier.closeNeedDm(now, bot, tr`Now run by "${name}"`, [
        tr`Message received; the scheduled task now uses the new bot.`,
      ]);
    const more = schedules.recheck(now);
    const modelLine = w.model
      ? tr`The model was set to ${w.model.name} as well. `
      : hadModel
        ? tr`The model chosen before (${hadModel}) was dropped; it now uses the new bot's. `
        : '';
    notifier.tellOwner(now, 'bot', tr`Bot changed`, [
      tr`${by} changed it in the admin console; from now on "${name}" runs it. ${modelLine}You can change, pause or resume it right here, in the chat it runs in, or on the task page.`,
      ...more,
    ]);
    return true;
  }
}
