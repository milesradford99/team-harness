// How much of a subscription is used (D-104): records what the agent mentions during tasks, which is what the web pages
// show; it can also be asked for by hand. Tasks are not affected if it is unavailable.
// Recorded by account, so bots sharing an account see the same one; those using this machine's login are recorded by
// agent.
import type { DatabaseSync } from 'node:sqlite';
import { type AgentKind, everyBot, loginType, type OwnSettings, readSettings } from '../config/index.ts';
import type { Executor, PlanWindow, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { agentPlan, hasPlan } from '../executor/index.ts';
import { clearSpent } from './account-state.ts';
import { isDirect } from './direct.ts';
import { throughLine } from './models.ts';
import { throughOwn } from './own-login.ts';
import type { State } from './state.ts';

export interface PlanNow {
  at: number;
  windows: PlanWindow[];
}

const MACHINE = 'machine:';
const AGENT_OF = { claude: 'claude-code', antigravity: 'antigravity' } as const;

/**
 * Which subscription this bot uses; undefined for those in the sandbox, which use an API key, and for Pi, which has no
 * subscription to look at.
 */
export function planOf({ direct, agent = 'claude-code' }: Pick<OwnSettings, 'direct' | 'agent'>): string | undefined {
  if (!direct || !hasPlan(agent)) return undefined;
  return direct.account ?? `${MACHINE}${agent}`;
}
/** Whose it is if this machine's login is used: which agent's. */
export const machineOf = (key: string): AgentKind | undefined =>
  key.startsWith(MACHINE) ? (key.slice(MACHINE.length) as AgentKind) : undefined;

const create = (db: DatabaseSync) =>
  db.exec('CREATE TABLE IF NOT EXISTS plan_now (account TEXT PRIMARY KEY, value TEXT NOT NULL)');

export function readPlan(db: DatabaseSync, key: string): PlanNow | undefined {
  create(db);
  const r = db.prepare('SELECT value FROM plan_now WHERE account = ?').get(key);
  return r && (JSON.parse(String(r.value)) as PlanNow);
}

function write(db: DatabaseSync, key: string, windows: PlanWindow[]) {
  create(db);
  const value = JSON.stringify({ at: Date.now(), windows } satisfies PlanNow);
  db.prepare('INSERT OR REPLACE INTO plan_now (account, value) VALUES (?, ?)').run(key, value);
}

/**
 * After someone else signs in or the account is signed out, the previous person's numbers must no longer be shown, nor
 * count as used up (D-105).
 */
export function forgetPlan(db: DatabaseSync, key: string) {
  create(db);
  db.prepare('DELETE FROM plan_now WHERE account = ?').run(key);
  clearSpent(db, key);
}

/** A task may mention only some of the windows; the others are kept until they reset. */
function note(db: DatabaseSync, key: string, windows: PlanWindow[]) {
  const same = (a: PlanWindow, b: PlanWindow) => a.span === b.span && a.models === b.models;
  const rest = (readPlan(db, key)?.windows ?? []).filter(
    (old) => (old.resetsAt ?? 0) > Date.now() && !windows.some((w) => same(w, old)),
  );
  write(db, key, [...windows, ...rest]);
}

/** Records what each turn mentions; the cards need it too, so it is passed on unchanged. */
export const watchPlan = (
  inner: Executor,
  db: DatabaseSync,
  keyOf: (sessionKey: string) => string | undefined,
): Executor => ({
  ...inner,
  async *runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
    for await (const e of inner.runTurn(req)) {
      const key = e.type === 'plan' && keyOf(req.sessionKey);
      if (key && e.type === 'plan') note(db, key, [...e.windows, ...(e.others ?? [])]);
      yield e;
    }
  },
});

/**
 * Asks right now. For bots with a network line, through the line (D-77). undefined means there is no subscription to
 * look at, such as not signed in or using an API key.
 */
export async function refreshPlan(state: State, key: string): Promise<PlanNow | undefined> {
  const agent = machineOf(key);
  let windows: PlanWindow[];
  if (agent) {
    const s = readSettings(state.dataDir);
    const mine = (s ? everyBot(s) : []).map((b) => b.settings).filter((b) => isDirect(b) && planOf(b) === key);
    const one = mine.find((b) => b.line) ?? mine[0];
    if (!one || !isDirect(one)) return undefined;
    windows = await throughLine(state, one, (proxy) => agentPlan(agent, { proxy }));
  } else windows = await throughOwn(state, key, (o) => agentPlan(AGENT_OF[loginType(key)], o));
  if (!windows.length) return undefined;
  write(state.db, key, windows);
  if (windows.every((x) => x.used < 1)) clearSpent(state.db, key);
  return readPlan(state.db, key);
}
