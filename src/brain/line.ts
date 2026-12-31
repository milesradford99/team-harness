// How the network line (D-77) is wired up: opens a line by the configuration, watches its exit, records the state for
// the web pages and notifies the admins of changes.
// In sandbox mode requests are sent by a process without network access (INV-16); the splitter for direct mode is in
// direct-line.ts.
import type { DatabaseSync } from 'node:sqlite';
import type { LineSettings, OwnSettings } from '../config/index.ts';
import {
  type Dial,
  dialer,
  type Exit,
  type Line,
  LineError,
  LineGuard,
  type LineSeen,
  type OpenLine,
  PROVIDER_DOMAINS,
  type Send,
  sameProvider,
  seeExit,
  sender,
  startLineProcess,
  traceUrl,
} from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { SetupError, type State } from './state.ts';

/** The name of the ISP password in secrets.json. */
export const ISP_KEY = 'line-isp';

/** A line that is not enabled yet and whose exit has not been confirmed. */
export type LineDraft = Omit<LineSettings, 'exit'>;

export function lineOf({ proxy, isp }: LineDraft, password: string | undefined): Line {
  if (!isp) return { proxy };
  if (isp.user !== undefined && !password) {
    throw new SetupError(
      tr`The ISP password of the network line is missing. Set it with team-harness key set ${ISP_KEY}.`,
    );
  }
  return { proxy, isp: { ...isp, ...(password === undefined ? {} : { password }) } };
}

export interface Opened extends OpenLine {
  /** Connects directly from this process: only for direct mode. */
  dial: Dial;
}

export async function openLine(
  { dataDir, secrets }: State,
  o: { line: LineDraft; direct: boolean; password?: string | undefined },
): Promise<Opened> {
  const line = lineOf(o.line, o.password ?? secrets.get(ISP_KEY));
  const dial = dialer(line);
  return { ...(o.direct ? sender(dial) : await startLineProcess({ dataDir, line })), dial };
}

/**
 * Which domains of a bot belong to its model provider: by the list in direct mode, by the model's address in the
 * sandbox.
 */
export function providerDomains(s: OwnSettings, line: LineDraft): string[] {
  if (s.direct) return line.domains ?? PROVIDER_DOMAINS;
  return s.model ? sameProvider(s.model.url) : [];
}

export const checkUrl = (s: OwnSettings, line: LineDraft) => line.check ?? traceUrl(providerDomains(s, line));

/** Opens a line, looks where it exits, and closes it. */
export async function tryLine(
  state: State,
  s: OwnSettings,
  line: LineDraft,
  password?: string | undefined,
): Promise<Exit> {
  const open = await openLine(state, { line, direct: s.direct !== undefined, password });
  try {
    return await seeExit(open.send, checkUrl(s, line));
  } finally {
    open.close();
  }
}

export type OnCheck = ConstructorParameters<typeof LineGuard>[0]['onCheck'];

/** Checks the exit of an open line until stop. */
export const guardOf = (s: OwnSettings, line: LineSettings, send: Send, onCheck: OnCheck = () => {}) =>
  new LineGuard({
    send,
    url: checkUrl(s, line),
    expected: line.exit,
    fixed: line.isp !== undefined,
    // For tests: no need to wait 10 minutes.
    freshMs: Number(process.env.TH_LINE_CHECK_MS) || undefined,
    onCheck,
  });

/**
 * For model requests outside the service (the self-check, saving a model): if a line is enabled, opens one temporarily,
 * uses it only if the exit is right, and closes it afterwards.
 */
export async function withLine<T>(state: State, s: OwnSettings, use: (send?: Send) => Promise<T>): Promise<T> {
  if (!s.line) return use();
  const open = await openLine(state, { line: s.line, direct: false });
  const guard = guardOf(s, s.line, open.send);
  try {
    await guard.ready();
    return await use(open.send);
  } finally {
    guard.stop();
    open.close();
  }
}

/** The service's latest check, as read by the web pages. */
export interface LineNow {
  at: number;
  exit?: Exit;
  problem?: string;
  /** Model requests are disabled. */
  stopped: boolean;
  /** Direct mode: hosts that recently did not use the line. */
  direct?: string[];
}

const create = (db: DatabaseSync) =>
  db.exec('CREATE TABLE IF NOT EXISTS line_now (one INTEGER PRIMARY KEY CHECK (one = 1), value TEXT NOT NULL)');

export function readLineNow(db: DatabaseSync): LineNow | undefined {
  create(db);
  const r = db.prepare('SELECT value FROM line_now').get();
  return r && (JSON.parse(String(r.value)) as LineNow);
}

export function writeLineNow(db: DatabaseSync, patch: Partial<LineNow>) {
  const value = { ...(readLineNow(db) ?? { at: Date.now(), stopped: true }), ...patch };
  db.prepare('INSERT OR REPLACE INTO line_now (one, value) VALUES (1, ?)').run(JSON.stringify(value));
}

/** Something to tell the admins in a private message. */
export interface Alarm {
  bad: boolean;
  title: string;
  line: string;
  /** A text with several lines; without it only line is shown. */
  lines?: string[];
  /** Model requests work again: what became of the interrupted tasks follows. */
  resumed?: true;
}

const ALARMS = {
  stopped: { bad: true, title: tr`The network line has a problem; model requests are disabled` },
  down: { bad: true, title: tr`The network line cannot connect; tasks may not run` },
  ok: { bad: false, title: tr`The network line works again`, resumed: true as const },
};
const SIDE_LABEL = { sandboxed: tr`Sandbox mode`, direct: tr`Direct mode` } as const;
const RESUME = tr`Tasks interrupted in the meantime continue automatically once it works again`;

type Side = keyof typeof SIDE_LABEL;
type Checked = LineSeen;
/**
 * If one side has a problem, that side's is reported; it only counts as recovered when both are fine (for the web
 * pages).
 */
const worst = (all: Checked[]) => all.find((s) => s.stopped) ?? all.find((s) => s.down);
/**
 * What the admins should know now; undefined while it is too early to tell. If the exit was never seen (right after the
 * start), requests are stopped too, but the reason is the connection.
 */
const stateOf = ({ exit, stopped, down, problem }: Checked): keyof typeof ALARMS | undefined =>
  stopped && exit ? 'stopped' : down ? 'down' : problem === undefined ? 'ok' : undefined;

function alarmOf(state: keyof typeof ALARMS, { exit, problem }: Checked, side?: Side, bots?: string[]): Alarm {
  const next =
    state === 'stopped'
      ? tr`You can also test and enable it again in the admin console`
      : tr`Check that the VPN software is running`;
  const fine = tr`Exit ${exit?.ip} (${exit?.region}). New tasks can run.`;
  const line = state === 'ok' ? fine : tr`${problem}. ${RESUME}. ${next}.`;
  const scope = side && bots?.length ? tr`Affected: ${SIDE_LABEL[side]} (${bots.join(tr`, `)})` : undefined;
  return { ...ALARMS[state], line, ...(scope ? { lines: [scope, line] } : {}) };
}

/**
 * The state of the line for one generation of bots (seats.ts). Once replaced, what it says no longer counts: it only
 * looks after tasks that are not finished and must not overwrite the present line.
 */
export interface LineReports {
  /**
   * The sandbox and direct mode have their own connections and look at their own exits; bots: the names of the bots on
   * this side that use the line.
   */
  check(side: Side, bots?: string[]): OnCheck;
  /** Also records a few things for the web pages; returns whether it counts. */
  note(patch: Partial<LineNow>): boolean;
  /** Has wanted called whenever a task is waiting for this side to work again. */
  wake(side: Side, wanted: () => void): void;
  /** Whether model requests of this side can be sent now; if not, it is looked at again soon. */
  up(side: Side): boolean;
}

/**
 * Writes one combined record for the web pages; disabling, losing and recovering are reported for each side, and with
 * several bots only for the side affected.
 */
export function lineReports(db: DatabaseSync, tell: (a: Alarm) => void) {
  let current: LineReports | undefined;
  const told = new Map<Side, keyof typeof ALARMS>();
  const clear = () => {
    create(db);
    db.exec('DELETE FROM line_now');
  };
  clear();
  const write = (seen: Map<Side, { now: Checked; bots?: string[] }>, only?: Side) => {
    const all = worst([...seen.values()].map((v) => v.now)) ?? [...seen.values()].at(-1)?.now;
    if (!all) return;
    writeLineNow(db, {
      at: Date.now(),
      exit: all.exit,
      problem: all.stopped || all.down ? all.problem : undefined,
      stopped: all.stopped,
    });
    const sides = only ? [only] : [...seen.keys()];
    for (const side of sides) {
      const entry = seen.get(side);
      if (!entry) continue;
      const state = stateOf(entry.now);
      const prev = told.get(side) ?? 'ok';
      if (state === undefined || state === prev) continue;
      told.set(side, state);
      tell(alarmOf(state, entry.now, side, entry.bots));
    }
  };
  return {
    next(): LineReports & { use(): void } {
      const seen = new Map<Side, { now: Checked; bots?: string[] }>();
      const wakes = new Map<Side, () => void>();
      // Said by a turn in direct mode: the agent goes around the line. Only enabling the line again solves that.
      let bypassed = false;
      const mine: LineReports = {
        check: (side, bots) => (now) => {
          const why = now.problem ?? now.unsure;
          if (why) console.error(tr`[Network line] ${why}`);
          seen.delete(side);
          seen.set(side, { now, ...(bots?.length ? { bots } : {}) });
          if (current === mine) write(seen, side);
        },
        wake: (side, wanted) => void wakes.set(side, wanted),
        up(side) {
          if (seen.get(side)?.now.problem === undefined) return side !== 'direct' || !bypassed;
          wakes.get(side)?.();
          return false;
        },
        note(patch) {
          bypassed ||= patch.problem !== undefined;
          if (current === mine) writeLineNow(db, patch);
          return current === mine;
        },
      };
      const use = () => {
        current = mine;
        clear();
        if (!seen.size) told.clear();
        write(seen);
      };
      return { ...mine, use };
    },
  };
}

/** Sends a request through the line and tells guard whether that worked. */
export const watched =
  (send: Send, guard: LineGuard): Send =>
  async (...request) => {
    try {
      const r = await send(...request);
      guard.worked();
      return r;
    } catch (e) {
      if (e instanceof LineError) guard.failed();
      throw e;
    }
  };
