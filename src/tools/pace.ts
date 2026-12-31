// Slows down websites used with a login (D-93): all groups share one real account, and going too fast or too often
// would get it restricted, so the platform queues and limits instead of relying on the agent.
// The numbers follow public advice from similar tools (docs/evidence.md); the websites do not publish any
// limits.

import { tr } from '../lang/index.ts';
import type { ToolStore } from './store.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Waits 10 to 25 seconds after the last one ended before starting the next, about as fast as a person reads a page. */
const GAP_MS = [10_000, 25_000] as const;
/** For tests, which do not wait that long. */
const SHORT_GAP_MS = Number(process.env.TH_SITE_GAP_MS);
/**
 * A command of the agent usually waits two minutes; with this many in front, ask it to come back later rather than wait
 * until it times out.
 */
const MAX_WAITING = 2;
/** The most times it may be opened a day, reading and writing together. */
const MAX_DAY = 200;
/**
 * With only the interval, an hour could use up the whole day, which no person would do. 60 assumes one page a minute.
 */
const MAX_HOUR = 60;
/** Comments, likes, follows and deletions: 3 to 5 minutes apart, at most 10 a day. */
const WRITE_GAP_MS = [3 * MINUTE, 5 * MINUTE] as const;
const MAX_WRITES = 10;
/** Publishing: 3 hours apart, at most 3 a day. Failed ones do not count here, only as one write. */
const POST_GAP_MS = 3 * HOUR;
const MAX_POSTS = 3;

export interface Visit {
  /** The website's name and what people call it. */
  site: string;
  label: string;
  access: 'read' | 'write';
  /** The first words of the command, such as `xiaohongshu publish`. */
  name: string;
}

const isPost = (name: string) => /^\S+ (?:publish|answer$)/.test(name);
const clock = (ms: number) => {
  const d = new Date(Math.ceil(ms / MINUTE) * MINUTE);
  const two = (n: number) => String(n).padStart(2, '0');
  return tr`${d.getMonth() + 1}-${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** Goes into the usage for the agent (catalog.ts) and matches the numbers above. */
export const paceRules = (labels: string[]): string[] => [
  `Read this before using ${labels.join(', ')}: all groups share one real account, and going too fast or too often gets it restricted or banned.`,
  '- The platform slows commands down: one at a time per website, 10 to 25 seconds apart. Waiting for tens of seconds is normal, so let the command finish and run them one after another.',
  `- Each website allows at most ${MAX_HOUR} uses per hour and ${MAX_DAY} per day. Comments, likes, follows and deletions are 3 to 5 minutes apart, at most ${MAX_WRITES} per day. Posts are 3 hours apart, at most ${MAX_POSTS} per day.`,
  '- Decide what you are looking for first, and open only the few most relevant results. Save results to a file and reuse them instead of querying again. Do not go through everything one by one or collect in bulk. If it takes many uses, first tell the user roughly how many and how long, and let them decide.',
  '- If a captcha, a security restriction or a rate limit appears, stop using that website at once and tell the user. Do not retry, and do not try other commands, parameters or ways of reaching the website.',
  '- Do not post, comment, like or follow in bulk, or send the same or similar content repeatedly. If a command fails or times out, check whether it took effect before running it again.',
  '- Slowing down does not make everything allowed. Xiaohongshu has announced that accounts whose posts or interactions are run by AI are restricted, and accounts run entirely by AI are banned. When the user asks to post, comment, like or follow there, explain this first and request access only after they confirm.',
];

interface Line {
  /** When the last one ended. */
  last: number;
  /** Those queued or running. */
  pending: Visit[];
  tail: Promise<void>;
}

export class Pace {
  readonly #store: ToolStore;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<unknown>;
  readonly #lines = new Map<string, Line>();

  constructor(store: ToolStore, now = Date.now, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
    this.#store = store;
    this.#now = now;
    this.#sleep = sleep;
  }

  /**
   * Why it cannot run now. Asked before the permission: a one-time approval must not be wasted on a call that is being
   * limited.
   */
  refuse(v: Visit): string | undefined {
    if (this.#store.paused(v.site)) return pausedText(v.label);
    const { pending } = this.#line(v.site);
    const past = this.#store.visits(v.site, new Date(this.#now() - 24 * HOUR).toISOString());
    const later = (ms: number, why: string) =>
      tr`To keep the account from being restricted, ${v.label} has to wait (${why}); run this after ${clock(ms)}. Do not retry in a loop or access it another way; tell the user the reason and when it can go on.`;
    /** The limit is used up: there is room again only when the earliest one is a day (or an hour) old. */
    const free = (all: { at: number }[], max: number, span = 24 * HOUR) =>
      (all[all.length - max]?.at ?? this.#now()) + span;
    if (past.length + pending.length >= MAX_DAY)
      return later(free(past, MAX_DAY), tr`already used ${MAX_DAY} times in 24 hours`);
    const hour = past.filter((p) => p.at > this.#now() - HOUR);
    if (hour.length + pending.length >= MAX_HOUR)
      return later(free(hour, MAX_HOUR, HOUR), tr`already used ${MAX_HOUR} times in an hour`);
    if (v.access === 'read')
      return pending.length > MAX_WAITING
        ? tr`${pending.length} operations are queued for ${v.label}; run this in a few minutes, and do not run several at once.`
        : undefined;
    // Writes do not queue: if one in front ran into a captcha while waiting, the approval would be wasted.
    if (pending.length)
      return tr`${v.label} is busy with another operation; run this in a minute or two. The approval stays valid.`;
    const writes = past.filter((p) => p.access === 'write');
    if (writes.length >= MAX_WRITES)
      return later(free(writes, MAX_WRITES), tr`already written ${MAX_WRITES} times in 24 hours`);
    const last = writes.at(-1)?.at ?? 0;
    // Derived from the time of the last one, so asking again gives the same answer.
    const next = last + WRITE_GAP_MS[0] + (last % (WRITE_GAP_MS[1] - WRITE_GAP_MS[0]));
    if (this.#now() < next) return later(next, tr`writes must be a few minutes apart`);
    if (!isPost(v.name)) return undefined;
    const posts = writes.filter((p) => p.ok && isPost(p.action));
    if (posts.length >= MAX_POSTS)
      return later(free(posts, MAX_POSTS), tr`already published ${MAX_POSTS} times in 24 hours`);
    const then = (posts.at(-1)?.at ?? 0) + POST_GAP_MS;
    return this.#now() < then ? later(then, tr`publishing must be 3 hours apart`) : undefined;
  }

  /**
   * Runs when its turn comes; if the website asked for verification while it was queued, does not run and returns
   * undefined.
   */
  async run<T extends { blocked?: boolean }>(v: Visit, work: () => Promise<T>): Promise<T | undefined> {
    const line = this.#line(v.site);
    const before = line.tail;
    let done = () => {};
    line.tail = new Promise((r) => {
      done = r;
    });
    line.pending.push(v);
    try {
      await before;
      const gap = SHORT_GAP_MS || GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0]);
      const wait = line.last + gap - this.#now();
      if (wait > 0) await this.#sleep(wait);
      if (this.#store.paused(v.site)) return undefined;
      try {
        const r = await work();
        if (r.blocked) this.#store.pause(v.site);
        return r;
      } finally {
        line.last = this.#now();
      }
    } finally {
      line.pending.splice(line.pending.indexOf(v), 1);
      done();
    }
  }

  #line(site: string): Line {
    let l = this.#lines.get(site);
    if (!l) {
      // After a restart, the interval continues from the last one.
      const past = this.#store.visits(site, new Date(this.#now() - HOUR).toISOString());
      l = { last: past.at(-1)?.at ?? 0, pending: [], tail: Promise.resolve() };
      this.#lines.set(site, l);
    }
    return l;
  }
}

export const pausedText = (label: string) =>
  tr`${label} asked for verification or limited the frequency of access, so the platform paused all operations on it to keep the account from being banned. Tell the user: it resumes after an admin opens this tool under "External tools" in the admin console, completes the verification in "Website logins" and clicks "Check login". Until then, do not retry or access it another way.`;
