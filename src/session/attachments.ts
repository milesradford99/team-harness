// Attachments in threads (D-74): before a turn starts, the attachments of the messages for the agent are fetched into
// the session's inbox and their paths are written down; after a turn succeeds, the files the agent put out are sent to
// the thread.
// What cannot be fetched or sent is explained and does not affect the turn. The files are deleted once a thread has had
// no new turn for a long time.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { Attachment, ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Bots } from './bots.ts';
import type { TopicLocks } from './lock.ts';
import type { SessionStore, Turn } from './store.ts';

const MB = 1024 * 1024;
/**
 * How much one turn fetches at most: per file, in total (nothing more is fetched once reached), how many, and how long
 * to wait altogether.
 */
const LIMITS = { file: 30 * MB, total: 100 * MB, count: 20, ms: 30_000 };
/** How many files one turn sends at most. */
const MAX_SEND = 10;
/** The files are deleted after a thread has had no new turn for this long. */
const KEEP_MS = 7 * 24 * 3600_000;
const CHECK_MS = 24 * 3600_000;

const EXPIRED =
  '(Team Harness) Older attachments of this thread have expired and were deleted. If you need them, ask the requester to send them again.';

export interface AttachmentsOptions {
  store: SessionStore;
  channel: ChannelAdapter;
  bots: Bots;
  locks: TopicLocks;
  log: (msg: string) => void;
}

/** The result of fetching: the lines to append to each message, and what to say on the card. */
export interface Brought {
  lines: Map<string, string[]>;
  facts: string[];
}

/**
 * Images mostly have no file name; the extension is worked out from the first bytes, so the agent's tools recognize
 * them.
 */
function imageExt(path: string): string {
  const b = Buffer.alloc(12);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, b, 0, b.length, 0);
  } finally {
    closeSync(fd);
  }
  if (b.toString('latin1', 0, 4) === '\x89PNG') return '.png';
  if (b.toString('hex', 0, 3) === 'ffd8ff') return '.jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return '.gif';
  return b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? '.webp' : '';
}

/**
 * Someone else chose the file name: keep only letters, digits and a few symbols, shorten long ones, keep the extension.
 */
export function safeName(name: string): string {
  const clean = name.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._-]+/, '');
  const ext = extname(clean).slice(0, 12);
  const stem = [...clean.slice(0, clean.length - extname(clean).length)].slice(0, 40).join('');
  return `${stem || tr`attachment`}${ext}`;
}

/** Whether number i may still be fetched: left is how much of the total remains. */
function checkLimits(i: number, left: number) {
  if (i >= LIMITS.count) throw new Error(tr`no more than ${LIMITS.count} attachments can be fetched at a time`);
  if (left <= 0) throw new Error(tr`attachments fetched at one time cannot exceed ${LIMITS.total / MB} MB in total`);
}

/** For those that could not be fetched, one sentence per reason. */
const missed = (why: string, [first = '', ...rest]: string[]) =>
  tr`The attachment "${first}"${rest.length ? tr` (one of ${rest.length + 1})` : ''} could not be fetched: ${why}`;

const labelOf = (a: Attachment) => a.name ?? (a.kind === 'image' ? tr`image` : tr`file`);

export class Attachments {
  readonly #o: AttachmentsOptions;

  constructor(o: AttachmentsOptions) {
    this.#o = o;
  }

  /** Fetched in the order given; earlier ones take the slots. A message should appear only once in messages. */
  async bring(
    turn: Turn,
    messages: { id: string; attachments?: Attachment[] }[],
    signal: AbortSignal,
  ): Promise<Brought> {
    const out: Brought = { lines: new Map(), facts: [] };
    const all = messages.flatMap((m) => (m.attachments ?? []).map((a) => ({ id: m.id, a })));
    if (!all.length) return out;
    const executor = this.#o.bots.of(turn);
    const { bot } = turn.thread;
    const dir = executor.inbox(turn.sessionKey);
    const until = AbortSignal.any([signal, AbortSignal.timeout(LIMITS.ms)]);
    let left = LIMITS.total;
    let pictures = false;
    const failed = new Map<string, string[]>();
    for (const [i, { id, a }] of all.entries()) {
      // Someone clicked Stop: no need to fetch more, and it is not a failure either.
      if (signal.aborted) break;
      let said: string;
      try {
        checkLimits(i, left);
        const file = await this.#fetch(dir, a, until, bot);
        left -= statSync(file).size;
        const hidden = a.kind === 'image' && !!executor.blind;
        pictures ||= hidden;
        said = `Attachment: ${file}${hidden ? ' (An image. The current model does not support images, so its content was not given to you. Do not guess what it shows)' : ''}`;
      } catch (e) {
        const why = until.aborted ? tr`took too long to fetch` : (e as Error).message;
        said = missed(why, [labelOf(a)]);
        failed.set(why, [...(failed.get(why) ?? []), labelOf(a)]);
      }
      out.lines.set(id, [...(out.lines.get(id) ?? []), said]);
    }
    for (const [why, labels] of failed) out.facts.push(missed(why, labels));
    if (pictures && executor.blind) out.facts.push(executor.blind);
    return out;
  }

  /**
   * Fetches one and returns where it is. One fetched before is used as it is: when a conversation cannot be resumed or
   * a turn is redone, the same messages are given again.
   */
  async #fetch(dir: string, a: Attachment, signal: AbortSignal, bot: string | undefined): Promise<string> {
    const key = createHash('sha256').update(a.ref).digest('hex').slice(0, 8);
    const had = readdirSync(dir).find((f) => f.startsWith(`${key}-`));
    if (had) return join(dir, had);
    // Sending it to the thread and handing it to the agent may fetch the same one at the same time.
    const part = join(dir, `.${key}-${randomUUID()}`);
    try {
      signal.throwIfAborted();
      await this.#o.channel.download(a, part, { maxBytes: LIMITS.file, signal, bot });
      const name = safeName(labelOf(a));
      const file = join(dir, `${key}-${name}${a.kind === 'image' && !extname(name) ? imageExt(part) : ''}`);
      renameSync(part, file);
      return file;
    } finally {
      rmSync(part, { force: true });
    }
  }

  /**
   * Sends the images of this command to its thread: the thread only has text, and readers would not know what the image
   * shows. What was fetched is kept for this turn and not fetched again.
   * Other files are not sent: their names are listed below the original words, and the originals are in the main chat.
   * If it fails it is only logged; the turn itself writes on the card why something could not be fetched.
   */
  async showImages(turn: Turn): Promise<void> {
    const { store, channel, bots, log } = this.#o;
    const images = turn.attachments.filter((a) => a.kind === 'image').slice(0, LIMITS.count);
    if (!images.length) return;
    const dir = bots.of(turn).inbox(turn.sessionKey);
    // Expired ones were deleted; the turn itself tells the agent.
    if (store.files(turn.threadKey) !== 'expired') store.setFiles(turn.threadKey, 'kept');
    const until = AbortSignal.timeout(LIMITS.ms);
    for (const a of images) {
      try {
        const file = await this.#fetch(dir, a, until, turn.thread.bot);
        await channel.sendFile(turn.thread, basename(file).slice(9), readFileSync(file));
      } catch (e) {
        log(tr`Cannot send the images of turn ${turn.id} to the thread: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Called when a turn starts. If earlier attachments were deleted after expiring, the agent is told once, so it does
   * not look for the old paths.
   */
  open(turn: Turn): string {
    const { store } = this.#o;
    const expired = store.files(turn.threadKey) === 'expired';
    // This turn may receive or send files; note it first, so they are cleaned up on expiry even after a crash in
    // between.
    store.setFiles(turn.threadKey, 'kept');
    return expired ? `${EXPIRED}\n\n` : '';
  }

  /**
   * Sends the files the agent put out to the thread and returns what to say on the card. Those that failed are kept and
   * sent after the next successful turn.
   */
  async send(turn: Turn, signal: AbortSignal, also?: ThreadRef): Promise<string[]> {
    const { channel, bots, log } = this.#o;
    const executor = bots.of(turn);
    const facts: string[] = [];
    let tried = 0;
    for (const file of executor.outgoing(turn.sessionKey)) {
      if (signal.aborted) break;
      if (!file.data) {
        facts.push(tr`The file "${file.name}" was not sent: ${file.problem}`);
        executor.settle(turn.sessionKey, file);
        continue;
      }
      if (tried++ >= MAX_SEND) {
        facts.push(
          tr`At most ${MAX_SEND} files are sent at a time; the rest will be sent after the next task finishes.`,
        );
        break;
      }
      try {
        for (const to of also ? [turn.thread, also] : [turn.thread]) await channel.sendFile(to, file.name, file.data);
        executor.settle(turn.sessionKey, file);
      } catch (e) {
        log(tr`The files of turn ${turn.id} could not be sent: ${(e as Error).message}`);
        facts.push(tr`The file "${file.name}" could not be sent: ${(e as Error).message}`);
      }
    }
    return facts;
  }

  /** Clean up once now, then once a day. */
  keepClean() {
    this.#expire();
    setInterval(() => this.#expire(), CHECK_MS).unref();
  }

  #expire() {
    const { store, bots, locks, log } = this.#o;
    for (const { threadKey, sessionKey } of store.staleFiles(new Date(Date.now() - KEEP_MS))) {
      // A thread someone has taken over is left alone until next time.
      if (!locks.acquire(sessionKey).ok) continue;
      try {
        store.setFiles(threadKey, bots.clearFiles(sessionKey) ? 'expired' : null);
      } catch (e) {
        log(tr`Cannot delete the expired files of session ${sessionKey}: ${(e as Error).message}`);
      } finally {
        locks.release(sessionKey);
      }
    }
  }
}
