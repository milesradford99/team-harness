// Sends and updates cards (D-61). Cards that keep changing (one per request) use card entities, which can be streamed
// and need the permission cardkit:card:write;
// without it, or with streaming turned off in the settings, ordinary cards are used and updated as a whole. Private
// cards and cards that are done after one click are always ordinary cards.
// Updates along the way may be lost: rate limits, exhausted quota and occasional failures are not retried, as the next
// update catches up. The result must arrive, so its failure is thrown.
import type { Card, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { FeishuApi } from './feishu-api.ts';
import { ANSWER_ID, renderCard, safeMarkdown, splitText } from './feishu-card-format.ts';
import type { FeishuEnds } from './feishu-ends.ts';
import { postContent } from './feishu-format.ts';
import { FeishuApiError, NO_PERMISSION } from './feishu-http.ts';
import type { FeishuPlaces } from './feishu-places.ts';

/** The API quota for this month is used up. */
const NO_QUOTA = 99991403;
/**
 * After the quota runs out, updates along the way pause for this long, leaving whatever quota may come back to the
 * results.
 */
const QUOTA_PAUSE_MS = 3600_000;
/** The card content itself is the problem (too many tables, for example); trying again as plain text helps. */
const BAD_CONTENT = new Set([230099, 11310, 200860, 300305]);
/**
 * A card entity can only be sent once, and Feishu checks this before the uuid. For a new one it means that an earlier
 * attempt did send it but the response was lost. It can go on being updated without the id of its message.
 */
const ALREADY_SENT = /\b200780\b/;
const EPOCH = Date.UTC(2026, 0, 1);

export interface FeishuCardsOptions {
  api: FeishuApi;
  appLink: string;
  log: (msg: string, level?: 'warn' | 'info') => void;
  places: FeishuPlaces;
  ends: FeishuEnds;
  /**
   * false: does not stream the answer and only updates when the steps change or the result is there, which saves API
   * quota.
   */
  stream: boolean;
}

/** Cards already sent: ref is `card:<card entity>:<message>`, without the message if it is unknown, or `msg:<message>`. */
interface Sent {
  card: Card;
  /** The remaining parts of an answer that was too long have been sent. */
  overflow?: string;
}

const changedOnlyAnswer = (a: Card | undefined, b: Card) =>
  !!a?.answer && !!b.answer && JSON.stringify({ ...a, answer: '' }) === JSON.stringify({ ...b, answer: '' });

export class FeishuCards {
  readonly #o: FeishuCardsOptions;
  /**
   * The previous state of cards being updated, used to tell whether only the answer changed. Forgotten once there is a
   * result.
   */
  readonly #sent = new Map<string, Sent>();
  readonly #seq = new Map<string, number>();
  #entities: boolean;
  #pausedUntil = 0;

  constructor(o: FeishuCardsOptions) {
    this.#o = o;
    this.#entities = o.stream;
  }

  async show(to: ThreadRef | { person: string }, card: Card, ref?: string): Promise<string> {
    if (card.tone === 'working' && ref) {
      await this.#progress(to, card, ref);
      return ref;
    }
    const [head = '', ...rest] = splitText(card.answer ?? '');
    const shown: Card = rest.length ? { ...card, answer: tr`${head}\n\n(continued in the messages below)` } : card;
    const old = ref && this.#sent.get(ref)?.overflow;
    const at = await this.#deliver(to, shown, ref);
    const overflow = rest.join('\n\n');
    if ('thread' in to && overflow && overflow !== old) {
      for (const part of rest) await this.#o.places.post(to, 'post', postContent(part));
    }
    // A card may be updated once more after its result (when a note is undone); it is only kept to remember whether the
    // rest of a long answer was sent.
    if (card.tone === 'working' || overflow) this.#sent.set(at, { card, ...(overflow ? { overflow } : {}) });
    else this.#sent.delete(at);
    return at;
  }

  /** An update along the way: a failure is logged and nothing more. */
  async #progress(to: ThreadRef | { person: string }, card: Card, ref: string) {
    if (Date.now() < this.#pausedUntil) return;
    const before = this.#sent.get(ref)?.card;
    const { answer, ...rest } = card;
    const [head = ''] = splitText(answer ?? '');
    const shown: Card = head && this.#o.stream ? { ...rest, answer: head } : rest;
    if (JSON.stringify(shown) === JSON.stringify(before)) return;
    const typing = changedOnlyAnswer(before, shown);
    try {
      const entity = entityOf(ref);
      // Streaming mode closes by itself after 10 minutes. Writing only the answer then fails, and one full update opens
      // it again.
      const typed = typing && entity && (await this.#type(entity, head));
      if (!typed) await this.#update(to, shown, ref, false);
      this.#sent.set(ref, { card: shown });
    } catch (e) {
      this.#pauseIfNoQuota(e);
      this.#o.log(tr`Cannot update the progress: ${(e as Error).message}`);
    }
  }

  async #type(entity: string, answer: string): Promise<boolean> {
    try {
      await this.#o.api.streamText(entity, ANSWER_ID, safeMarkdown(answer), this.#next(entity));
      return true;
    } catch (e) {
      this.#pauseIfNoQuota(e);
      return false;
    }
  }

  #pauseIfNoQuota(e: unknown) {
    if (!(e instanceof FeishuApiError) || e.code !== NO_QUOTA) return;
    this.#pausedUntil = Date.now() + QUOTA_PAUSE_MS;
    this.#o.log(
      tr`The API quota for this month is used up. Progress updates are paused and only results are sent.`,
      'warn',
    );
  }

  /** Sends or updates; if the content is rejected, tries once more with the answer as plain text. */
  async #deliver(to: ThreadRef | { person: string }, card: Card, ref: string | undefined): Promise<string> {
    const go = (plainAnswer: boolean) =>
      ref ? this.#update(to, card, ref, true, plainAnswer) : this.#create(to, card, plainAnswer);
    try {
      return await go(false);
    } catch (e) {
      if (!(e instanceof FeishuApiError) || !BAD_CONTENT.has(e.code) || !card.answer) throw e;
      this.#o.log(tr`Feishu cannot parse the format of the answer; sending it as plain text: ${e.message}`, 'warn');
      return go(true);
    }
  }

  async #render(card: Card, thread: string | undefined, stream: boolean, plainAnswer = false): Promise<string> {
    const { appLink, ends } = this.#o;
    await Promise.all([card.about, ...(card.topics ?? []).map((t) => t.thread)].map((t) => ends.find(t)));
    return JSON.stringify(renderCard(card, { thread, appLink, end: ends.known, stream, plainAnswer }));
  }

  async #create(to: ThreadRef | { person: string }, card: Card, plainAnswer: boolean): Promise<string> {
    const { api, places } = this.#o;
    const thread = 'thread' in to ? to.thread : undefined;
    const post = (content: string) =>
      'person' in to
        ? api.sendTo(to.person.slice(to.person.indexOf(':') + 1), 'interactive', content)
        : places.post(to, 'interactive', content);
    const entity = card.live ? await this.#newEntity(await this.#render(card, thread, true, plainAnswer)) : undefined;
    if (entity) {
      const since = Date.now();
      const message = await post(JSON.stringify({ type: 'card', data: { card_id: entity } })).catch((e: Error) => {
        if (!ALREADY_SENT.test(e.message)) throw e;
        return 'thread' in to ? places.lostCard(to, since) : undefined;
      });
      return message ? `card:${entity}:${message}` : `card:${entity}`;
    }
    return `msg:${await post(await this.#render(card, thread, false, plainAnswer))}`;
  }

  /** Creates a card entity. Without the permission it is never tried again, and the log says so once. */
  async #newEntity(json: string): Promise<string | undefined> {
    if (!this.#entities) return undefined;
    try {
      return await this.#o.api.createCard(json);
    } catch (e) {
      if (!(e instanceof FeishuApiError) || !NO_PERMISSION.has(e.code)) throw e;
      this.#entities = false;
      this.#o.log(
        tr`Missing the permission for streaming cards (cardkit:card:write); updating at intervals instead: ${e.message}`,
        'warn',
      );
      return undefined;
    }
  }

  async #update(
    to: ThreadRef | { person: string },
    card: Card,
    ref: string,
    retry: boolean,
    plainAnswer = false,
  ): Promise<string> {
    const thread = 'thread' in to ? to.thread : undefined;
    const entity = entityOf(ref);
    const json = await this.#render(card, thread, !!entity, plainAnswer);
    if (entity) await this.#o.api.updateCard(entity, json, this.#next(entity), retry);
    else await this.#o.api.patchCard(ref.slice('msg:'.length), json, retry);
    return ref;
  }

  /**
   * The sequence number of each card must keep growing. It is based on time, so it carries on after the service
   * restarts.
   */
  #next(entity: string): number {
    const n = Math.max((this.#seq.get(entity) ?? 0) + 1, Math.floor((Date.now() - EPOCH) / 100));
    this.#seq.set(entity, n);
    return n;
  }
}

const entityOf = (ref: string) => /^card:([^:]+)/.exec(ref)?.[1];
