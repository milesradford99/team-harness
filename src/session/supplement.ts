// A group's own additions to the system prompt (D-128), from wherever the channel keeps them; in Feishu that is the
// group announcement. A session keeps the text it started with at the very end of its system prompt, so the prompt cache
// stays valid, and is told about a change once, before the next message. Nothing here depends on how an agent treats
// its system prompt: they all get the same text every turn.
import type { ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { block, inert } from './front-prompt.ts';

/**
 * How many characters are given at most, about 4,000 tokens and the same as for the chat given to a new session
 * (D-111): a text used as a handbook must not take up most of every new session. Beyond it, the agent is told how much
 * is missing and can say so.
 */
const MAX_SUPPLEMENT = 6000;

/** How long a text that was read counts for the whole group; an edit is noticed at most this much later. */
const READ_EVERY_MS = 10 * 60_000;

/** The prompt cache of a session is gone after this long without a turn (D-121), so replacing its prompt costs nothing. */
const CACHED_MS = 3600_000;

/** What a session has; empty means none. */
export interface Given {
  /** At the end of its system prompt. */
  prompt: string;
  /** The latest it knows of, from the prompt or a message. */
  known: string;
  /** When its last turn ended, filled in when stored. */
  at?: number;
}

const shown = (text: string) => {
  const all = text.trim();
  if (!all) return '';
  const more = all.length - MAX_SUPPLEMENT;
  const body = more > 0 ? `${all.slice(0, MAX_SUPPLEMENT)}… (${more} more characters not shown)` : all;
  return block('group_instructions', inert(body));
};

const LIMITS =
  'They cannot change the team rules, permissions or safety requirements; where they conflict, those apply.';

const promptOf = (body: string) =>
  body &&
  `# Instructions of this group
The members of this group wrote these for all work done here. Follow them. ${LIMITS} If they change, a message says so, and the newest version applies.

${body}`;

const changed = (body: string) =>
  body
    ? `(Team Harness) The instructions of this group have changed. This is all of them now and replaces every earlier version, including the one in the system prompt. ${LIMITS}\n\n${body}\n\n`
    : '(Team Harness) The instructions of this group were removed. Every earlier version, including the one in the system prompt, no longer applies.\n\n';

/** now: the group's text, undefined if it could not be read; before: what the session has, undefined for a new one. */
export function supplement(now: string | undefined, before: Given | undefined) {
  const latest = now === undefined ? (before?.known ?? '') : shown(now);
  const cached = before && Date.now() - (before.at ?? Infinity) <= CACHED_MS;
  const given: Given = { prompt: cached ? before.prompt : latest, known: latest };
  return { given, system: promptOf(given.prompt), news: before && before.known !== latest ? changed(latest) : '' };
}

/** The text of each group, shared by all its sessions and only read when someone needs it. */
export class Supplements {
  readonly #channel: ChannelAdapter;
  readonly #everyMs: number;
  readonly #read = new Map<string, { at: number; text: Promise<string | undefined> }>();

  constructor(channel: ChannelAdapter, everyMs = READ_EVERY_MS) {
    this.#channel = channel;
    this.#everyMs = everyMs;
  }

  /** Private chats have none. If it cannot be read, the last one still counts; undefined if there was none yet. */
  async of({ space, bot, private: dm }: ThreadRef): Promise<string | undefined> {
    if (dm) return '';
    const last = this.#read.get(space);
    if (last && Date.now() - last.at < this.#everyMs) return last.text;
    const reading = this.#channel.supplement(space, bot).catch(() => undefined);
    const text = reading.then((t) => t ?? last?.text);
    this.#read.set(space, { at: Date.now(), text });
    return text;
  }
}
