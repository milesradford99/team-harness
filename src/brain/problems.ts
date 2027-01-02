// What goes wrong while the service runs, from everywhere it is written down, with the same problem in one entry
// (D-136): errors in the service's log, failed tasks, calls of server-side tools, and tool calls inside tasks. The
// console shows text; agents only get safe, which has no names, addresses and credentials.
// From groups that can read sensitive repositories safe only says what kind of problem it is (INV-06).
import { recentLog } from '../config/index.ts';
import { outageOf } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { type PastTurn, pastTurns, ToolErrors, whyNot } from '../session/index.ts';
import { ToolStore } from '../tools/index.ts';
import { redactor } from './redact.ts';
import type { State } from './state.ts';

export type Source = 'log' | 'task' | 'tool' | 'call';

export interface Problem {
  /** What all occurrences have in common: the safe text without numbers. */
  id: string;
  source: Source;
  level: 'bad' | 'warn';
  text: string;
  safe: string;
  times: number;
  first: number;
  last: number;
  /** Some of the tasks it happened in, the latest first. */
  turns: number[];
  /** Goes away by itself or is part of normal work: counted, not analyzed. */
  minor: boolean;
}

type Seen = Pick<Problem, 'source' | 'level' | 'text' | 'safe' | 'minor'> & { at: number; turn?: number };

/** Enough for the error and where it happened; the rest is in the log and the task's record. */
const MAX_TEXT = 300;
const MAX_TURNS = 5;
/** So many errors in a few days are the same few over and over. */
const MAX_LOG = 5000;

const clip = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line;
};

/** Without the path of the log, which the runner adds, and when a quota comes back: both differ every time. */
const bare = (error: string) =>
  error
    .replace(/[（(]runner (?:log|日志)[:：][^）)]*[）)]/g, '')
    .replace(/ · resets .*$/m, '')
    .trim();

/**
 * The quota of a subscription is used up; it comes back by itself (D-104). Not an API key without credit, which someone
 * has to top up.
 */
const QUOTA =
  /hit your .{0,40}limit|usage limit reached|quota of the .{1,60} is used up|(?<!模型服务)的\S{0,12}额度已用完/i;

const kindOf = (s: Seen) => `${s.source}:${s.safe.replace(/\b[\da-f]{7,}\b/gi, '#').replace(/\d+/g, '#')}`;

const rank = (p: Problem) => (p.minor ? 2 : p.level === 'bad' ? 0 : 1);

/** The same problem once: those that need attention first, errors before warnings, then the latest. */
export function groupProblems(all: Seen[]): Problem[] {
  const out = new Map<string, Problem>();
  for (const s of all.toSorted((a, b) => a.at - b.at || (a.turn ?? 0) - (b.turn ?? 0))) {
    const id = kindOf(s);
    const before = out.get(id);
    const turns = [...new Set([...(s.turn ? [s.turn] : []), ...(before?.turns ?? [])])].slice(0, MAX_TURNS);
    const { at, turn: _, ...what } = s;
    out.set(id, {
      ...{ ...what, id, turns, first: before?.first ?? at, last: at, times: (before?.times ?? 0) + 1 },
      minor: s.minor && (before?.minor ?? true),
    });
  }
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || b.last - a.last);
}

/** Everything since a moment, in milliseconds. log is only given by tests. */
export function problemsSince({ db, secrets }: State, since: number, log = recentLog(MAX_LOG, since)): Problem[] {
  const redact = redactor(secrets, new AccessHistory(db));
  const safe = (text: string) => clip(redact(text));
  const { exclusive } = new Grants(db, 'brain');
  const failed = pastTurns(db, { status: ['failed'], since, limit: -1 });
  const calls = new ToolStore(db).troubles(since);
  const errors = new ToolErrors(db).since(since);
  const ids = [...new Set([...calls, ...errors].map((c) => c.turnId))];
  const groups = new Map(pastTurns(db, { ids, limit: -1 }).map((t) => [t.id, t.group]));
  /** A call whose task is unknown is treated like one from a sensitive group. */
  const open = (turn: number) => {
    const group = groups.get(turn);
    return group !== undefined && !exclusive(group);
  };
  return groupProblems([
    ...fromLog(log, failed, safe),
    ...fromTurns(db, failed, exclusive, safe),
    ...calls.map(({ tool, action, outcome, reason, turnId, at }): Seen => {
      // Only the first word of an action is the tool's own; the rest is what someone looked for.
      const name = `${tool} ${action.split(' ')[0]}`;
      const what = outcome === 'denied' ? tr`The tool ${name} was refused` : tr`The tool ${name} failed`;
      const text = clip(`${what}: ${reason}`);
      const level = outcome === 'denied' ? 'warn' : 'bad';
      return {
        ...{ source: 'tool', level, text, safe: open(turnId) ? safe(text) : what },
        ...{ at: Date.parse(at), turn: turnId, minor: false },
      };
    }),
    ...errors.map(({ tool, said, turnId, at }): Seen => {
      const own = tool.replace(/^mcp__team__/, '');
      const what = tr`A call of ${own} failed inside a task`;
      const text = clip(said ? `${what}: ${said}` : what);
      // A command that ends with an error is how an agent works, such as a test that is still failing.
      const minor = !tool.startsWith('mcp__');
      return { source: 'call', level: 'warn', text, safe: open(turnId) ? safe(text) : what, at, turn: turnId, minor };
    }),
  ]);
}

/** A failed task is in the log as well, and is only counted once. */
function fromLog(log: ReturnType<typeof recentLog>, failed: PastTurn[], safe: (text: string) => string): Seen[] {
  const told = new Set(failed.flatMap((t) => (t.error ? [t.error.split('\n')[0] ?? ''] : [])).filter(Boolean));
  return log
    .filter((l) => l.level !== 'info' && ![...told].some((e) => l.text.includes(e)))
    .map(({ at, level, text }) => ({
      ...{ source: 'log', level: level === 'error' ? 'bad' : 'warn', minor: false, at },
      ...{ text: clip(text), safe: safe(text) },
    }));
}

function fromTurns(
  db: State['db'],
  failed: PastTurn[],
  exclusive: (group: string) => boolean,
  safe: (text: string) => string,
): Seen[] {
  const reasons = whyNot(db, failed);
  const ends = db.prepare('SELECT status FROM turns WHERE reply_id = ? ORDER BY id DESC LIMIT 1');
  return failed.map((t) => {
    const said = reasons.get(t.id) ?? tr`The task failed`;
    const why = bare(t.error ?? '');
    const text = clip(why && why !== said ? `${said}: ${why}` : said);
    const end = ends.get(t.replyId)?.status;
    return {
      ...{ source: 'task', level: 'bad', text, at: Date.parse(t.createdAt), turn: t.id },
      safe: exclusive(t.group) ? said : safe(text),
      // A later round of the same request worked, or it will by itself.
      minor: end === 'done' || QUOTA.test(text) || outageOf(said) === 'line',
    };
  });
}
