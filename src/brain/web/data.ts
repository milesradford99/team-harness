// The data the web pages show, looked up in the modules. Read-only, changes nothing.
import { resolve } from 'node:path';
import type { Identity } from '../../contracts/index.ts';
import { createEgressLog, type PastRequest, type TurnRequests } from '../../gateway/index.ts';
import { AccessHistory, type Edge, isPrivate, type PastTicket } from '../../policy/index.ts';
import {
  countTurns,
  type PastTurn,
  type PastTurnQuery,
  type PastUse,
  pastTurns,
  pastUse,
  type Schedule,
  ScheduleStore,
} from '../../session/index.ts';
import { type PastCall, TOOL_SYSTEM, ToolStore } from '../../tools/index.ts';
import { loadPrices, type TurnUsage, usageByTurn } from '../usage.ts';
import type { Web } from './context.ts';

export const DAY = 24 * 60 * 60 * 1000;
export const keyOf = (i: { channel: string; id: string }) => `${i.channel}:${i.id}`;
/**
 * Groups in Feishu start with oc_; the terminal channel has only one, called main. Private chats do not count as
 * groups.
 */
export const isGroup = (key: string) => !isPrivate(key) && /:oc_|^terminal:main$/.test(key);

/** Before the brain has ever run there is no table. */
export const hasTurns = ({ state: { db } }: Web): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turns'").get();

/**
 * The turns that match, newest first, all of them if there is no limit. There is no end to the history, so a page says
 * which ones it needs.
 */
export const turnsOf = (w: Web, q: PastTurnQuery): PastTurn[] =>
  hasTurns(w) ? pastTurns(w.state.db, { limit: -1, ...q }) : [];

/** How many there are, without loading them. */
export const countOf = (w: Web, q: PastTurnQuery): number => (hasTurns(w) ? countTurns(w.state.db, q) : 0);

/** The turns that say how things are now, newest first: the last two weeks, and older ones still waiting for someone. */
export function latelyOf(w: Web): PastTurn[] {
  const all = [...turnsOf(w, { since: Date.now() - 14 * DAY }), ...turnsOf(w, { status: ['held'] })];
  return [...new Map(all.map((t) => [t.id, t])).values()].sort((a, b) => b.id - a.id);
}

export const schedulesOf = (w: Web) => new ScheduleStore(w.state.db);
/** For a turn started by a scheduled task, which one (D-101). */
export function scheduleOf(w: Web, { origin, originId = 0 }: PastTurn): Schedule | undefined {
  const run = origin === 'schedule' ? schedulesOf(w).run(originId) : undefined;
  return run && schedulesOf(w).get(run.scheduleId);
}

export const historyOf = (w: Web) => new AccessHistory(w.state.db);

/** How the first bot is written in addresses, as it has no number. */
export const FIRST = 'first';

export const requestCounts = (w: Web, turns: PastTurn[]): Map<number, TurnRequests> =>
  createEgressLog(w.state.db).counts(turns.map((t) => t.id));

export interface TurnData {
  turn: PastTurn;
  /**
   * Others who gave tasks in the same thread before: what they had the agent leave in the working directory is used in
   * this turn too (INV-03).
   */
  before: Identity[];
  tickets: PastTicket[];
  requests: PastRequest[];
  calls: PastCall[];
  /** The approval requests mentioned by requests, including those created in earlier turns. */
  approvals: Map<string, PastTicket>;
  usage: TurnUsage | undefined;
}

export function turnData(w: Web, id: number): TurnData | undefined {
  const [turn] = turnsOf(w, { id });
  if (!turn) return undefined;
  const history = historyOf(w);
  const requests = createEgressLog(w.state.db).ofTurn(id);
  const calls = new ToolStore(w.state.db).callsOfTurn(id);
  const mentioned = new Set([...requests, ...calls].map((r) => r.ticket).filter(Boolean));
  const before = turnsOf(w, { sessionKey: turn.sessionKey })
    .filter((t) => t.id < id && keyOf(t.commander) !== keyOf(turn.commander))
    .map((t): [string, Identity] => [keyOf(t.commander), t.commander]);
  return {
    turn,
    before: [...new Map(before).values()],
    tickets: history.ofTurn(id),
    requests,
    calls,
    approvals: new Map([...mentioned].flatMap((t) => history.ticket(t) ?? []).map((t) => [t.id, t])),
    usage: usageOf(w, { id })[0],
  };
}

export const pricesFile = (w: Web) => resolve(w.state.dataDir, 'prices.json');
/** The usage of the turns that match. */
export const usageOf = (w: Web, q: PastTurnQuery): TurnUsage[] =>
  usageByTurn(w.state, loadPrices(pricesFile(w)), turnsOf(w, q));

/** How often a person, group or bot used it in the last 30 days, and when last. */
export interface Activity {
  count: number;
  last: string;
}

/** Who used which bot where, the latest first. */
export const useOf = (w: Web): PastUse[] => (hasTurns(w) ? pastUse(w.state.db, Date.now() - 30 * DAY) : []);

/** Added up by person, group or bot, the latest first. */
export function activity(use: PastUse[], key: (u: PastUse) => string): Map<string, Activity> {
  const out = new Map<string, Activity>();
  for (const u of use) {
    const a = out.get(key(u)) ?? { count: 0, last: u.last };
    a.count += u.count;
    out.set(key(u), a);
  }
  return out;
}

export interface Member {
  key: string;
  name: string;
  admin: boolean;
  /** Separately authorized for direct mode. */
  user: boolean;
  roles: string[];
  /** Access given to this person directly, not through roles. */
  grants: Edge[];
}

/** People who asked something, have access, or were seen in a group. */
export function membersOf(w: Web, use = useOf(w)): Member[] {
  const history = historyOf(w);
  const edges = history.current().filter((e) => e.subject.startsWith('user:'));
  const names = new Map(
    history
      .known()
      .filter((k) => !isGroup(k.key) && !isPrivate(k.key) && !/^(bot|job):/.test(k.key))
      .map((k) => [k.key, k.name]),
  );
  for (const { person, name } of use) if (!names.has(person)) names.set(person, name);
  for (const e of edges) {
    const key = e.subject.slice('user:'.length);
    if (!names.has(key)) names.set(key, key);
  }
  // Numbers recorded before the change to union_id cannot be matched to a person (D-88).
  return [...names]
    .filter(([key]) => !key.startsWith('feishu:ou_'))
    .map(([key, name]): Member => {
      const mine = edges.filter((e) => e.subject === `user:${key}`);
      return {
        key,
        name,
        admin: mine.some((e) => e.relation === 'owner' && e.object === 'set:all'),
        user: mine.some((e) => e.object === 'set:direct'),
        roles: mine.filter((e) => e.object.startsWith('role:')).map((e) => e.object.slice('role:'.length)),
        grants: mine.filter((e) => e.relation !== 'member' && e.object !== 'set:all'),
      };
    })
    .sort(
      (a, b) =>
        Number(b.admin) - Number(a.admin) || Number(b.user) - Number(a.user) || a.name.localeCompare(b.name, 'zh'),
    );
}

export interface Resource {
  /** `system/group/repository`, or a whole group `system/group/*`. */
  id: string;
  system: string;
  name: string;
  sensitive: boolean;
  /** Counts as one of "all business repositories". */
  business: boolean;
}

/** The connected repositories; server-side tools are registered as resources too but have a page of their own. */
export function resourcesOf(w: Web): Resource[] {
  return historyOf(w)
    .current()
    .filter((e) => e.relation === 'in' && e.subject.startsWith('res:') && !e.subject.startsWith(`res:${TOOL_SYSTEM}/`))
    .map((e) => {
      const id = e.subject.slice('res:'.length);
      const [system = ''] = id.split('/');
      const [sensitive, business] = [e.object === 'set:all', e.object === 'set:business'];
      return { id, system, name: id.slice(system.length + 1), sensitive, business };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The permissions that cover this resource: given for it directly, for its group, or for all business repositories.
 * Admins are listed separately.
 */
export function grantsOn(w: Web, r: Resource): Edge[] {
  const parts = r.id.split('/');
  const covers = new Set([
    `res:${r.id}`,
    ...parts.slice(1, -1).map((_, i) => `res:${parts.slice(0, i + 2).join('/')}/*`),
  ]);
  if (r.business) covers.add('set:business');
  return historyOf(w)
    .current()
    .filter((e) => e.relation !== 'in' && covers.has(e.object));
}
