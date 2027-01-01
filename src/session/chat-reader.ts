// For the front and tasks to page back through the main chat (D-69): a stretch at a time, or by keyword. Only what they
// are allowed to see; the end says how to go further back.
import type { ChannelAdapter, HistoryMessage, ThreadRef } from '../contracts/index.ts';
import { type FileLines, stamp } from './context.ts';
import { block, inert } from './front-prompt.ts';
import type { Replies } from './replies.ts';

/**
 * How many messages at a time without a keyword; with one, how many hits at most, each with a few messages around it.
 */
const COUNT = 20;
const MAX_HITS = 10;
const AROUND = 2;
/** How many pages to go back when searching (50 messages each); if that is not enough, it says how far it got. */
const MAX_PAGES = 10;
/** Characters per message and in total: Claude Code cuts tool results off at 25,000 tokens. */
const MAX_ONE = 4000;
const MAX_ALL = 16_000;

export interface ChatReaderOptions {
  channel: ChannelAdapter;
  replies: Replies;
}

/** Fetches the attachments of the messages to be returned. */
type Bring = (messages: HistoryMessage[]) => Promise<FileLines>;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}… (${text.length - max} more characters not shown)` : text;
const timeOf = (m: HistoryMessage) => m.at ?? 0;
const second = (m: HistoryMessage | undefined) => Math.floor((m?.at ?? 0) / 1000);

/** Times are in this machine's time zone, like the ones it is shown. */
export function parse(text: string): number {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text.trim());
  if (!m) throw new Error(`Cannot read before "${text}". Write it as "2026-12-20 14:03:22" or "2026-12-20".`);
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

/** Keeps the latest count messages; those from the same second stay together, so nothing is skipped when paging on. */
function latest(all: HistoryMessage[], count: number): HistoryMessage[] {
  let from = Math.max(0, all.length - count);
  while (from > 0 && second(all[from - 1]) === second(all[from])) from--;
  return all.slice(from);
}

/** Those with all keywords, plus a few around them; neighbors become one stretch. hits are positions, oldest first. */
function groups(all: HistoryMessage[], hits: number[]): HistoryMessage[][] {
  const out: { to: number; messages: HistoryMessage[] }[] = [];
  for (const at of hits) {
    const last = out.at(-1);
    const from = Math.max(at - AROUND, last ? last.to : 0);
    const to = Math.min(at + AROUND + 1, all.length);
    if (last && from <= last.to) last.messages.push(...all.slice(last.to, to));
    else out.push({ to, messages: all.slice(from, to) });
    (out.at(-1) as { to: number }).to = to;
  }
  return out.map((g) => g.messages);
}

export class ChatReader {
  readonly #o: ChatReaderOptions;

  constructor(o: ChatReaderOptions) {
    this.#o = o;
  }

  async read(main: ThreadRef, keyword: string | undefined, before: string | undefined, bring: Bring): Promise<string> {
    const start = before ? parse(before) : Date.now() + 1000;
    const words = (keyword ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const isHit = (m: HistoryMessage) => words.every((w) => m.text.toLowerCase().includes(w));
    const enough = (all: HistoryMessage[]) =>
      words.length ? all.filter(isHit).length >= MAX_HITS : all.length >= COUNT;
    const { all, next } = await this.#back(main, start, enough);
    if (!words.length) return this.#told([latest(all, COUNT)], all, next, bring);
    const hits = all.flatMap((m, i) => (isHit(m) ? [i] : []));
    if (!hits.length) {
      const seen =
        next === undefined ? 'All messages before that time have been searched' : `Searched back to ${stamp(next)}`;
      const more = next === undefined ? '' : `; to search further back, set before to that time`;
      return `No message contains all of: ${words.map((w) => `"${w}"`).join(', ')}. ${seen}${more}. Shorter words, or words more likely to appear in the original, may work better.`;
    }
    return this.#told(groups(all, hits.slice(-MAX_HITS)), all, next, bring);
  }

  /**
   * Pages from new to old until there is enough. next: from which moment older ones continue, if it is not at the end.
   */
  async #back(main: ThreadRef, start: number, enough: (all: HistoryMessage[]) => boolean) {
    const { channel, replies } = this.#o;
    let all: HistoryMessage[] = [];
    let next: number | undefined = start;
    for (let i = 0; i < MAX_PAGES && next !== undefined && !enough(all); i++) {
      const page = await channel.earlier(main, next);
      // The bot's cards are replaced with what it said then, and the lines for tasks are left out.
      all = [...replies.recall(page.messages), ...all];
      next = page.next;
    }
    return { all, next };
  }

  async #told(parts: HistoryMessage[][], all: HistoryMessage[], next: number | undefined, bring: Bring) {
    // If it is too long, drops the oldest ones but keeps at least one.
    const size = (m: HistoryMessage) => Math.min(m.text.length, MAX_ONE);
    let total = parts.flat().reduce((n, m) => n + size(m), 0);
    const kept = parts.map((p) => [...p]);
    while (total > MAX_ALL && kept.flat().length > 1) {
      if (!kept[0]?.length) kept.shift();
      else total -= size(kept[0].shift() as HistoryMessage);
    }
    const shown = kept.filter((p) => p.length);
    const first = shown[0]?.[0];
    if (!first) return 'There are no messages before that time.';
    const files = await bring(shown.flat());
    const line = (m: HistoryMessage) =>
      [`[${stamp(timeOf(m))} ${m.sender.name}] ${cut(m.text, MAX_ONE)}`, ...(files.get(m.id) ?? [])].join('\n');
    const body = shown.map((p) => p.map((m) => inert(line(m))).join('\n')).join('\n…\n');
    const more = next !== undefined || first !== all[0];
    const end = more
      ? `There are earlier messages. To continue, set before to ${stamp(timeOf(first))}.`
      : 'There are no earlier messages.';
    return `${block('chat', body)}\n${end}`;
  }
}
