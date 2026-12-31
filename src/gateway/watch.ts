// Watches a merge request (D-70, D-110): while a task waits for checks or a review, or keeps following it, the service
// looks at it regularly, read-only.
// Only uses addresses listed in the connection settings: a system whose settings do not allow these APIs cannot be
// watched. Currently reads GitHub's format.
// Asks with the marker from last time, so that the platform does not count the call when nothing changed:
// https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
import type { ChangeRef, ChangeState, ChangeWatcher, Feedback } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { apiBase, type Issuers } from './issuers.ts';
import { need } from './match.ts';
import type { System, Systems } from './systems.ts';
import { credentialHeader } from './verdict.ts';

const TIMEOUT_MS = 15_000;
const PAGE = 100;
const MAX_PAGES = 10;
/** For how many addresses the last content is remembered. */
const MAX_KEPT = 500;
/** Conclusions that count as passed; all others count as not passed. */
const GOOD = new Set(['success', 'neutral', 'skipped']);
/**
 * Checks that were not started because of quota or payment also conclude as failed; only this sentence in the
 * explanation tells them apart (docs/evidence.md).
 */
const UNSTARTED = /^The job was not started because/;
/** People who can write the repository, and members of the organization it belongs to. */
const MEMBERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
/**
 * When rate limited without being told for how long, wait this long before asking again. At least a minute is
 * officially required.
 */
const LIMITED_MS = 60_000;

type Json = Record<string, unknown>;

const paths = (repo: string, n: number | string, sha = 'x', run: unknown = 1) => ({
  pull: `/repos/${repo}/pulls/${n}`,
  reviews: `/repos/${repo}/pulls/${n}/reviews`,
  runs: `/repos/${repo}/commits/${sha}/check-runs`,
  status: `/repos/${repo}/commits/${sha}/status`,
  notes: `/repos/${repo}/check-runs/${run}/annotations`,
  comments: `/repos/${repo}/issues/${n}/comments`,
  inline: `/repos/${repo}/pulls/${n}/comments`,
});

class Watcher implements ChangeWatcher {
  readonly #systems: Systems;
  readonly #issuers: Issuers;
  /** The last marker and content of each address, in order; the oldest go when there are too many. */
  readonly #kept = new Map<string, { etag: string; body: unknown }>();
  /** Rate limited by the platform until this time. Asking during that time may get the account blocked. */
  readonly #limited = new Map<string, number>();

  constructor(systems: Systems, issuers: Issuers) {
    this.#systems = systems;
    this.#issuers = issuers;
  }

  find(text: string): ChangeRef | undefined {
    const m = /^https:\/\/([^/]+)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(text.trim());
    if (!m) return undefined;
    const [host, name, n] = [m[1] as string, (m[2] as string).toLowerCase(), Number(m[3])];
    const s = this.#systems.list().find((x) => x.hosts.some((h) => h === host || h === `${host}:443`));
    const { notes: _, ...needed } = paths(name, n);
    if (!s || !Object.values(needed).every((p) => this.#listed(s, p, name))) return undefined;
    return { ref: { system: s.name, name }, number: n, url: `https://${host}/${m[2]}/pull/${n}` };
  }

  /** The settings allow this address, and it belongs to this very repository. */
  #listed(s: System, path: string, name: string): boolean {
    const m = need(s, 'GET', `${apiBase(s)}${path}`);
    return m?.resource === name && m.access === 'read';
  }

  async look({ ref, number }: ChangeRef): Promise<ChangeState> {
    const s = this.#systems.get(ref.system);
    if (!s || s.off) throw new Error(tr`${ref.system} is disabled or not connected`);
    const pull = (await this.#get(s, ref.name, paths(ref.name, number).pull)) as Json;
    const { sha, ref: branch } = (pull.head ?? {}) as Json;
    const head = { sha: String(sha ?? ''), branch: String(branch ?? '') };
    const at = paths(ref.name, number, head.sha);
    const list = (path: string) => this.#all(s, ref.name, path, (b) => b);
    const [all, status, reviews, comments, inline] = await Promise.all([
      this.#all(s, ref.name, at.runs, (b) => (b as Json).check_runs),
      this.#get(s, ref.name, at.status),
      ...[at.reviews, at.comments, at.inline].map(list),
    ]);
    const runs = (all ?? []).filter((r) => !replaced(r, all ?? []));
    const checks = checksOf(runs, status as Json);
    const author = loginOf(pull);
    return {
      state: pull.merged === true ? 'merged' : pull.state === 'closed' ? 'closed' : 'open',
      checks: checks === 'failed' && (await this.#unstarted(s, ref.name, runs, status as Json)) ? 'unstarted' : checks,
      head,
      ...(typeof pull.mergeable === 'boolean' ? { conflict: !pull.mergeable } : {}),
      feedback: [
        ...(reviews ?? []).flatMap((r) => feedbackOf('review', r, r.submitted_at, author)),
        ...[...(comments ?? []), ...(inline ?? [])].flatMap((c) => feedbackOf('comment', c, c.created_at, author)),
      ],
      ...(typeof pull.created_at === 'string' ? { createdAt: Date.parse(pull.created_at) } : {}),
    };
  }

  /**
   * Every failed one was never started by the platform. Settings from earlier may not allow this API; then they cannot
   * be told apart and count as not passed.
   */
  async #unstarted(s: System, name: string, runs: Json[], status: Json): Promise<boolean> {
    if (runs.length === 0 || (Number(status.total_count ?? 0) > 0 && status.state !== 'success')) return false;
    for (const r of runs.filter((x) => !GOOD.has(String(x.conclusion)))) {
      if (!(r.output as Json | undefined)?.annotations_count) return false;
      const { notes: path } = paths(name, 1, 'x', r.id);
      const notes = this.#listed(s, path, name) ? await this.#get(s, name, path) : undefined;
      if (!Array.isArray(notes) || !notes.some((n: Json) => UNSTARTED.test(String(n.message)))) return false;
    }
    return true;
  }

  async #all(s: System, name: string, path: string, list: (body: unknown) => unknown): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const got = list(await this.#get(s, name, `${path}?per_page=${PAGE}&page=${page}`));
      if (Array.isArray(got)) out.push(...got);
      if (!Array.isArray(got) || got.length < PAGE) break;
    }
    return out;
  }

  async #get(s: System, name: string, path: string): Promise<unknown> {
    const url = `${apiBase(s)}${path}`;
    const old = this.#kept.get(url);
    if (Date.now() < (this.#limited.get(s.name) ?? 0))
      throw new Error(tr`${s.name} has reached its limit of calls; it will be checked again later`);
    const key = await this.#issuers.key(s, name, 'read');
    const [header, value] = key ? credentialHeader(s, key.value, false) : [undefined, ''];
    const r = await fetch(url, {
      // Redirects are not followed: the credential only goes to listed addresses.
      redirect: 'error',
      headers: {
        accept: 'application/vnd.github+json',
        ...(header ? { [header]: value } : {}),
        ...(old ? { 'if-none-match': old.etag } : {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((e: Error & { cause?: Error }) => {
      throw new Error(tr`Cannot connect to ${s.name}: ${e.cause?.message || e.message}`);
    });
    if (r.status === 304 && old) return old.body;
    const until = r.ok ? undefined : limitedUntil(r);
    if (until) this.#limited.set(s.name, until);
    if (!r.ok) throw new Error(tr`${s.name} returned ${r.status}`);
    const body = await r.json();
    this.#keep(url, r.headers.get('etag'), body);
    return body;
  }

  #keep(url: string, etag: string | null, body: unknown) {
    this.#kept.delete(url);
    if (etag) this.#kept.set(url, { etag, body });
    const [oldest] = this.#kept.keys();
    if (this.#kept.size > MAX_KEPT && oldest) this.#kept.delete(oldest);
  }
}

const loginOf = (x: Json) => String((x.user as Json | undefined)?.login ?? '');

/** Reviews not submitted yet or dismissed do not count. */
function feedbackOf(kind: Feedback['kind'], x: Json, at: unknown, author: string): Feedback[] {
  if (typeof at !== 'string' || x.state === 'DISMISSED') return [];
  const trusted = MEMBERS.has(String(x.author_association)) || (x.user as Json | undefined)?.type === 'Bot';
  const byAuthor = !!author && loginOf(x) === author;
  // The two kinds of comments are numbered separately.
  const id = `${kind === 'review' ? 'r' : x.pull_request_review_id === undefined ? 'c' : 'l'}${x.id}`;
  return [{ id, kind, at: Date.parse(at), empty: !String(x.body ?? '').trim(), trusted, byAuthor }];
}

/** When it may ask again after being rate limited; undefined if this is not a rate limit. */
function limitedUntil({ status, headers }: Response): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const after = Number(headers.get('retry-after'));
  if (after > 0) return Date.now() + after * 1000;
  if (headers.get('x-ratelimit-remaining') === '0') return Number(headers.get('x-ratelimit-reset')) * 1000;
  return status === 429 ? Date.now() + LIMITED_MS : undefined;
}

/**
 * If one with the same name started again, the earlier canceled one does not count; if it was canceled and not run
 * again, it still counts as not passed.
 */
const replaced = (r: Json, all: Json[]) =>
  r.conclusion === 'cancelled' && all.some((x) => x.name === r.name && Number(x.id) > Number(r.id));

/**
 * There are two kinds of checks, check runs and commit statuses, which are taken together. Without any status the
 * platform also answers pending, so look at the count.
 */
function checksOf(runs: Json[], status: Json): ChangeState['checks'] {
  const old = Number(status.total_count ?? 0) > 0 ? String(status.state) : undefined;
  if (!runs.length && !old) return 'none';
  if (runs.some((r) => r.status !== 'completed') || old === 'pending') return 'running';
  return runs.every((r) => GOOD.has(String(r.conclusion))) && (!old || old === 'success') ? 'passed' : 'failed';
}

export const createWatcher = (systems: Systems, issuers: Issuers): ChangeWatcher => new Watcher(systems, issuers);
