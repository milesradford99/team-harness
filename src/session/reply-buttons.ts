// The buttons on a request's card (D-61): stop, retry, answer a question, undo what was remembered, and the approval
// buttons placed here when private messages do not arrive.
import type { CardClick, CardFeedback, Identity, NoteBook } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import { type Acks, SEEN } from './acks.ts';
import { type ColdTalk, talkOf } from './cold-talk.ts';
import { answerPrompt, pickedOption } from './questions.ts';
import type { Replies } from './replies.ts';
import { askedOf, end } from './reply-view.ts';
import type { SessionStore } from './store.ts';
import { ANSWER, RETRY } from './turn-kinds.ts';
import type { Waits } from './waits.ts';

export interface ReplyButtonsOptions {
  store: SessionStore;
  replies: Replies;
  access: TopicAccess;
  acks: Acks;
  book: () => NoteBook | undefined;
  /** Stops the running turn of this request; returns false if none is running. */
  abort: (replyId: number, by: Identity) => boolean;
  /** Cancel waiting, stop and resume following pull requests, stop background services. */
  waits: Pick<Waits, 'cancel' | 'unfollow' | 'refollow' | 'jobs'>;
  /** Choosing whether to continue a long conversation (D-130). */
  cold: Pick<ColdTalk, 'press'>;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
}

const no = (text: string): CardFeedback => ({ ok: false, text });
const yes = (text: string): CardFeedback => ({ ok: true, text });

export class ReplyButtons {
  readonly #o: ReplyButtonsOptions;

  constructor(o: ReplyButtonsOptions) {
    this.#o = o;
  }

  press(replyId: number, { button, by }: CardClick): CardFeedback {
    if (button === 'stop') return this.#unhang(replyId, by) ?? this.stop(replyId, by);
    if (button === 'unwait')
      return this.#o.waits.cancel(replyId, by) ? yes(tr`No longer waiting`) : no(tr`It is no longer waiting`);
    if (button === 'unfollow')
      return this.#o.waits.unfollow(replyId, by)
        ? yes(tr`No longer following`)
        : no(tr`It is no longer being followed`);
    if (button === 'unserve')
      return this.#o.waits.jobs.unserve(replyId, by) ? yes(tr`Stopping`) : no(tr`The service has stopped`);
    if (button === 'refollow') {
      const why = this.#o.waits.refollow(replyId, by);
      return why ? no(why) : yes(tr`Following again`);
    }
    if (button === SEEN) return this.#o.acks.press(replyId, by);
    if (button === 'retry') return this.#retry(replyId, by);
    const talk = talkOf(button);
    if (talk) return this.#o.cold.press(replyId, talk, by);
    if (button.startsWith('pick:')) return this.#pick(replyId, button, by);
    const asked = askedOf(button);
    if (asked) {
      // The outcome is written on this request's card, which is not replaced as a whole.
      const { ok, text } = this.#o.access.press(asked.card, asked.button, by);
      return { ok, text };
    }
    const note = /^note:(\w+):(\d+)$/.exec(button);
    if (note) return this.#note(replyId, button, note[1] as string, Number(note[2]), by);
    return no(tr`This action does not exist`);
  }

  /**
   * Already answered and only waiting for background tasks ("Stop waiting"): only this turn ends; registered waits and
   * followed pull requests stay.
   */
  #unhang(replyId: number, by: Identity): CardFeedback | undefined {
    const { replies, abort } = this.#o;
    if (!replies.view(replyId).background?.length || !abort(replyId, by)) return undefined;
    replies.update(replyId, { now: tr`Finishing`, background: [] }, true);
    return yes(tr`No longer waiting for the background tasks`);
  }

  /** Anyone who sees this card can stop it; the card says who did. */
  stop(replyId: number, by: Identity): CardFeedback {
    const { store, replies, abort, waits } = this.#o;
    const last = store.latest(replyId);
    // If something was approved while it was running, the turn to redo it is already queued and is canceled as well.
    // One that waits for a person before it starts is canceled the same way.
    const queued = last?.status === 'pending' || last?.status === 'held';
    // The task is stopped, so what it waits for is not needed either. Followed pull requests stay until someone speaks
    // again (#held in wait-clock.ts).
    waits.cancel(replyId, by);
    if (queued) store.setStatus(last.id, 'stopped');
    if (abort(replyId, by)) {
      replies.update(replyId, { now: tr`Stopping`, background: [] }, true);
      return yes(tr`Stopping`);
    }
    // Nothing is running; what there is to stop is following.
    if (!queued)
      return waits.unfollow(replyId, by, 'stopped') ? yes(tr`No longer following`) : no(tr`The task has ended`);
    replies.update(replyId, (v) => {
      if (v.phase === 'held') v.waits = [];
      end(v, { how: 'stopped', by: by.name }, 0);
    });
    return yes(tr`Canceled`);
  }

  /** Continuing counts as the requester's command and uses their access, so only they can click it (INV-03). */
  #retry(replyId: number, by: Identity): CardFeedback {
    const { store, replies, kick } = this.#o;
    const first = store.turn(replyId);
    const last = store.latest(replyId);
    if (!first || !last) return no(tr`The task does not exist. Mention the bot again`);
    const { commander } = first;
    if (commander.id !== by.id) return no(tr`Only ${commander.name} can do this: the task continues with their access`);
    const { paused, lapsed } = replies.view(replyId);
    if (!paused && !lapsed && !['failed', 'interrupted', 'stopped'].includes(last.status))
      return no(tr`The task is running`);
    // It lapsed before it started (cold-talk.ts): nothing was done, so the same turn runs.
    if (lapsed && last.status === 'rejected') {
      store.setStatus(last.id, 'pending');
      replies.proceed(replyId, tr`Continuing`);
      kick(first.threadKey);
      return yes(tr`Continuing`);
    }
    const why = paused
      ? 'The limit of automatic rounds was reached, and the requester confirmed to continue'
      : lapsed
        ? 'Nobody handled the access request and it lapsed, so the requester asked to request it again'
        : 'The last run stopped before the task was finished';
    const prompt = `${why}. Finish the task and answer the question in full. The original command:\n${first.prompt}`;
    if (store.follow(first, `${RETRY}${last.id}`, prompt) === undefined) return no(tr`The task is running`);
    replies.proceed(replyId, tr`Continuing`);
    kick(first.threadKey);
    return yes(tr`Continuing`);
  }

  /** An option is the requester's next command, so again only they can click it (INV-03). */
  #pick(replyId: number, button: string, by: Identity): CardFeedback {
    const { store, replies, kick } = this.#o;
    const first = store.turn(replyId);
    const last = store.latest(replyId);
    const { asking } = replies.view(replyId);
    const option = asking && pickedOption(asking, button);
    if (!first || !last || !option) return no(tr`This question has been answered`);
    if (first.commander.id !== by.id)
      return no(tr`Only ${first.commander.name} can answer this. Others can reply in the thread and mention the bot`);
    const next = { ...asking, picked: [...asking.picked, option] };
    if (next.picked.length < next.questions.length) {
      replies.update(replyId, { asking: next });
      return yes(tr`Chose ${option}`);
    }
    if (store.follow(first, `${ANSWER}${last.id}`, answerPrompt(next)) === undefined)
      return no(tr`This question has been answered`);
    replies.proceed(replyId, tr`Answer received; continuing`);
    replies.update(replyId, (v) => void v.facts.push(tr`${by.name} chose: ${next.picked.join(tr`, `)}.`));
    kick(first.threadKey);
    return yes(tr`Chose ${option}`);
  }

  /**
   * Changing a note writes to the repository, which takes longer than 3 seconds, so it is accepted first and written on
   * the card when done.
   */
  #note(replyId: number, button: string, action: string, id: number, by: Identity): CardFeedback {
    const { store, replies, access, follow } = this.#o;
    const book = this.#o.book();
    const turn = store.turn(replyId);
    if (!turn || !book) return no(tr`This cannot be changed right now`);
    const change = async () => {
      const r = await book.press(action, id, access.group(turn.thread), by);
      replies.update(replyId, (v) => {
        v.folds = v.folds.map((p) => {
          if (!p.buttons?.some((b) => b.value === button)) return p;
          return r.ok ? { title: r.text, lines: p.lines } : { ...p, lines: [...p.lines, r.text] };
        });
      });
    };
    follow(change());
    return yes(tr`Changing it`);
  }
}
