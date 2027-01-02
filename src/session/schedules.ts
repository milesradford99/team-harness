// Arranging scheduled tasks (D-101): draft, confirm, ask the admins for access, pause, resume, delete. The agent can only
// draft; it takes a click on the card (INV-15). Only admins can grant write access to a task (INV-12, D-103). How it runs
// when it is time is in schedule-runs.ts and schedule-clock.ts.
import type {
  AccessDesk,
  CardClick,
  CardFeedback,
  ChannelAdapter,
  Identity,
  ResourceRef,
  ThreadRef,
} from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { sameBot } from './bots.ts';
import type { PrivateCards } from './private-cards.ts';
import { sameOne } from './running.ts';
import { askWrites, decideWrites } from './schedule-approval.ts';
import {
  cardOf,
  DRAFT_MS,
  firstLines,
  jobCard,
  type Need,
  pausedCard,
  planCard,
  planDone,
  planOf,
  refText,
} from './schedule-cards.ts';
import { closeDraft, replaceCard, sameWork } from './schedule-drafts.ts';
import type { Change } from './schedule-guide.ts';
import type { NoticeKind, ScheduleNotifier } from './schedule-notify.ts';
import { scheduleBot, scheduleGroup } from './schedule-place.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import {
  adminMayResume,
  type Draft,
  jobOf,
  type Schedule,
  type ScheduleStore,
  type Spec,
  whyNoRun,
} from './schedule-store.ts';
import { isOver, nextRun, stampIn, triggerOf, whyBad } from './schedule-time.ts';

export interface SchedulesOptions {
  store: ScheduleStore;
  desk: AccessDesk;
  /** How the chat is written in the access table. */
  group: (thread: ThreadRef) => string;
  channel: ChannelAdapter;
  cards: PrivateCards;
  notifier: ScheduleNotifier;
  runs: ScheduleRuns;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

type Click = Pick<CardClick, 'card' | 'button' | 'by'>;
/**
 * Where it was clicked: page is a member's task page, which cannot approve lasting access (INV-20); machine is the
 * admin console, clicked by an admin of the service's machine (D-112).
 */
export type Where = 'chat' | 'page' | 'machine';

const no = (text: string): CardFeedback => ({ ok: false, text });
const keyOf = (who: Identity) => `${who.channel}:${who.id}`;

export class Schedules {
  readonly #o: SchedulesOptions;

  constructor(o: SchedulesOptions) {
    this.#o = o;
  }

  isAdmin = (who: Identity) => this.#o.desk.jobs.admins(who.channel).people.includes(keyOf(who));

  #approver(channel: string): string {
    return this.#o.desk.jobs.admins(channel).names.slice(0, 3).join(tr`, `) || tr`an admin`;
  }

  needs(s: Schedule, spec: Spec): Need[] {
    const { desk, group } = this.#o;
    const bot = scheduleBot(s);
    return desk.jobs.needs({
      job: jobOf(s, spec).id,
      group: scheduleGroup(s, group),
      by: s.owner,
      bot,
      refs: spec.writes,
    });
  }

  /**
   * Drafts one and sends a card to have it confirmed. base is the one to change. Errors are thrown as text for the
   * agent.
   */
  async draft(
    owner: Identity,
    thread: ThreadRef,
    want: Omit<Spec, 'version' | 'rev'>,
    base?: Schedule,
    samples?: string[],
  ): Promise<{ id: number; needs: Need[] }> {
    const { store, desk, channel } = this.#o;
    const now = Date.now();
    const version = Math.max(base?.spec?.version ?? 0, base?.draft?.version ?? 0) + 1;
    const rev = base?.spec && sameWork(base.spec, want) ? base.spec.rev : version;
    const draft: Draft = { ...want, version, rev, at: now };
    const home = { space: thread.space, thread: '', ...sameBot(thread) };
    const probe: Schedule = base ?? { ...{ id: 0, state: 'draft', owner, home, fails: 0, createdAt: now } };
    const needs = this.needs(probe, draft);
    const blind = needs.filter((n) => n.state === 'unreadable').map((n) => refText(n.ref));
    const why = `This chat cannot read ${blind.join(', ')}. Check the name and write it as "system/resource".`;
    if (blind.length) throw new Error(why);
    if (base) closeDraft(this.#o, base, tr`Replaced by a newer change`);
    const s = base ? store.set(base.id, { draft }) : store.add({ ...probe, draft });
    const facts = { schedule: s, needs, admin: this.isAdmin(owner), approver: this.#approver(owner.channel), samples };
    try {
      const ref = await channel.show(thread, planOf({ ...facts, caution: desk.jobs.caution(scheduleBot(s)) }));
      store.set(s.id, { card: { thread, ref } });
    } catch (e) {
      // If the card was not sent, nobody can confirm it.
      store.set(s.id, { draft: undefined, ...(s.spec ? {} : { state: 'deleted' as const }) });
      throw e;
    }
    return { id: s.id, needs };
  }

  /** Someone clicked a card of a scheduled task; returns undefined for other cards. */
  press({ card, button, by }: Click, where: Where = 'chat'): CardFeedback | undefined {
    const c = cardOf(card);
    const s = c && this.#o.store.get(c.id);
    if (!c || c.kind === 'move' || c.kind === 'join') return undefined;
    if (!s || s.state === 'deleted') return no(tr`This scheduled task has been deleted`);
    if (c.kind === 'plan') return this.#confirm(s, c.version, button, by, where === 'chat');
    if (c.kind === 'job')
      return where === 'machine' || this.isAdmin(by)
        ? this.#approve(s, c.version, button, by)
        : no(tr`Not applied: only admins can approve this`);
    const mine = sameOne(s.owner, by);
    if (!mine && where !== 'machine') return no(tr`Only ${s.owner.name} can resume this`);
    if (s.state !== 'paused') return no(tr`This scheduled task is not paused`);
    if (!mine && !adminMayResume(s)) return no(tr`${s.owner.name} paused this and only they can resume it`);
    const r = this.#resumed(s, button === 'resume-try', where === 'chat');
    if (!mine && r.ok && r.card)
      this.#notify(s, 'resume', [tr`${by.name} resumed it in the admin console.`, ...r.card.lines], r.text);
    return r;
  }

  #confirm(s: Schedule, version: number, button: string, by: Identity, inChat: boolean): CardFeedback {
    const { store, desk } = this.#o;
    const { draft: d } = s;
    if (!sameOne(s.owner, by)) return no(tr`Only ${s.owner.name} can confirm this`);
    if (d?.version !== version) return no(tr`This card is no longer valid; use the latest one`);
    if (Date.now() - d.at > DRAFT_MS) return no(tr`This card has expired. Schedule it again`);
    const { at: _, ...spec } = d;
    if (button === 'no') {
      const card = closeDraft(
        this.#o,
        s,
        s.spec ? tr`The change was canceled; the current scheduled task runs as usual` : tr`Canceled`,
      );
      if (!s.spec) store.set(s.id, { state: 'deleted' });
      return { ok: true, text: tr`Canceled`, ...(card ? { card } : {}) };
    }
    if (!['ok', ...(triggerOf(spec.when) ? [] : ['try'])].includes(button)) return no(tr`This action does not exist`);
    const bad = whyBad(spec.when, Date.now());
    if (bad) return no(bad);
    // The content changed, so the access granted to the old content cannot be used any more (D-103).
    if (s.spec && s.spec.rev !== spec.rev) desk.jobs.revoke(jobOf(s, s.spec).id);
    const fresh = { spec, draft: undefined, card: undefined, why: undefined, auto: undefined, byAdmin: undefined };
    const now = store.set(s.id, { ...fresh, fails: 0, declinedAt: undefined });
    const { text, lines } = this.#enable(now, button === 'try', inChat);
    const card = planDone(planCard(s.id, version), tr`The scheduled task "${spec.title}": ${text}`, lines);
    replaceCard(this.#o, s, card);
    return { ok: true, text, card };
  }

  /**
   * clicked: the person just clicked the card themselves. An admin's click counts as approval; merely saying so to the
   * agent does not (INV-12).
   */
  #enable(s: Schedule, now: boolean, clicked: boolean): { text: string; lines: string[] } {
    const { store, desk, runs } = this.#o;
    const spec = s.spec as Spec;
    // Without a message there is nothing to run for.
    const first = now && !triggerOf(spec.when);
    const needs = this.needs(s, spec);
    const asks = needs.filter((n) => n.state === 'ask' || n.soon).map((n) => n.ref);
    const must = needs.some((n) => n.state === 'ask');
    const granted = clicked && asks.length > 0 && desk.jobs.grant(jobOf(s, spec), asks, s.owner);
    if (must && !granted) {
      const fresh = { why: undefined, auto: undefined, byAdmin: undefined, asked: asks, runFirst: first };
      this.ask(store.set(s.id, { state: 'asking', nextAt: undefined, ...fresh }), asks, false);
      const who = this.#approver(s.owner.channel);
      return {
        text: tr`Needs an approval`,
        lines: [
          tr`Asked ${who} for write access to ${asks.map(refText).join(tr`, `)}. It starts running once approved.`,
        ],
      };
    }
    const nextAt = nextRun(spec.when, Date.now());
    if (isOver(spec.when, Date.now()) && !first) {
      runs.pause(s, tr`The planned time has passed and it did not run. If you still need it, schedule another time.`);
      return {
        text: tr`The planned time has passed`,
        lines: [tr`It did not run. If you still need it, schedule another time.`],
      };
    }
    const clean = { asked: undefined, why: undefined, auto: undefined, byAdmin: undefined, skip: undefined, fails: 0 };
    store.set(s.id, { state: 'active', nextAt, runFirst: first || undefined, ...clean });
    return { text: tr`Enabled`, lines: firstLines(spec.when, nextAt, first) };
  }

  ask = (s: Schedule, refs: ResourceRef[], soon: boolean) => askWrites(this.#o, s, refs, soon);

  /** An admin grants it to this task, or rejects it. */
  #approve(s: Schedule, version: number, button: string, by: Identity): CardFeedback {
    const { result, granted } = decideWrites(this.#o, s, version, button, by);
    if (granted?.state === 'asking') {
      const { text, lines } = this.#enable(granted, !!granted.runFirst, false);
      this.#notify(granted, 'writes', [tr`${by.name} approved the write access.`, ...lines], text, version);
    }
    return result;
  }

  #notify(s: Schedule, kind: NoticeKind, lines: string[], text: string, seq?: number) {
    this.#o.notifier.tellOwner(s, kind, text, lines, { tone: 'done', ...(seq === undefined ? {} : { seq }) });
  }

  #resumed(s: Schedule, first: boolean, clicked: boolean): CardFeedback {
    if (!s.spec) return no(tr`This scheduled task is not confirmed yet`);
    if (!first && isOver(s.spec.when, Date.now())) return no(tr`The planned time has passed. Schedule another time`);
    const { text, lines } = this.#enable(s, first, clicked);
    const card = planDone(pausedCard(s.id), tr`The scheduled task "${s.spec.title}": ${text}`, lines);
    this.#o.follow(this.#o.cards.replace(card));
    return { ok: true, text, card };
  }

  /**
   * Explicitly asked for by someone, so it takes effect at once. Who may do what was checked by the caller; returns a
   * sentence describing the outcome.
   */
  change(s: Schedule, what: Change, by: Identity): CardFeedback {
    const { store } = this.#o;
    const ok = (text: string) => ({ ok: true, text });
    if (!sameOne(s.owner, by) && !(this.isAdmin(by) && (what === 'pause' || what === 'delete')))
      return no(tr`Only ${s.owner.name} can change this scheduled task`);
    if (what === 'delete') {
      this.remove(s);
      return ok(tr`Deleted; this cannot be undone`);
    }
    if (!s.spec) return no(tr`This scheduled task has not been confirmed yet. Confirm it on the card first`);
    if (what === 'resume')
      return s.state === 'paused'
        ? this.#resumed(s, false, false)
        : no(tr`It is not paused, so there is nothing to resume`);
    if (what === 'run') {
      const why = whyNoRun(s, !!store.current(s.id));
      if (why) return no(why);
      store.set(s.id, { runFirst: true });
      return ok(tr`About to run; the results go to a new thread`);
    }
    if (s.state !== 'active') return no(tr`It is not planned to run`);
    if (what === 'pause') {
      const why = tr`Paused by ${by.name}.`;
      const byAdmin = !sameOne(s.owner, by) || undefined;
      store.set(s.id, { state: 'paused', nextAt: undefined, why, byAdmin, runFirst: undefined });
      return ok(tr`Paused`);
    }
    if (s.nextAt === undefined) return no(tr`There is no next run to skip`);
    store.set(s.id, { skip: true });
    return ok(tr`The run at ${stampIn(s.spec.when.zone, s.nextAt)} will be skipped`);
  }

  /**
   * After changing the bot: in direct mode no approval is needed, in the sandbox it is; the other way round, one
   * waiting for approval need not wait any more. Returns what to tell them.
   */
  recheck(s: Schedule): string[] {
    if (!s.spec || !['active', 'asking'].includes(s.state)) return [];
    if (this.needs(s, s.spec).some((n) => n.state === 'ask') === (s.state === 'asking')) return [];
    return this.#enable(s, !!s.runFirst, false).lines;
  }

  /**
   * Deletes it: its access is withdrawn as well, and cards waiting for a click say so. The records of its runs stay.
   */
  remove(s: Schedule) {
    const { store, desk, cards, follow } = this.#o;
    closeDraft(this.#o, s, tr`This scheduled task has been deleted`);
    if (s.spec) {
      desk.jobs.revoke(jobOf(s, s.spec).id);
      for (const id of [jobCard(s.id, s.spec.version), pausedCard(s.id)])
        follow(
          cards.replace(
            planDone(id, tr`The scheduled task "${s.spec.title}" was deleted`, [tr`Nothing to do here.`], 'info'),
          ),
        );
    }
    store.set(s.id, { state: 'deleted', nextAt: undefined, asked: undefined, runFirst: undefined });
  }

  /** A draft nobody clicked lapses. */
  expire(s: Schedule) {
    closeDraft(this.#o, s, tr`Not confirmed within 24 hours, so it lapsed`);
    if (!s.spec) this.#o.store.set(s.id, { state: 'deleted' });
  }
}
