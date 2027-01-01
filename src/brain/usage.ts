// Usage: team-harness usage [--data-dir DIR] [--prices FILE]
//
// Based on model_usage, the ledger of the model relay (INV-05). Lists for each turn the session, who gave the command,
// the group, the number of requests, the kinds of tokens, the cache hit rate and the cost,
// then the totals by requester and group. The SDK's own count for the same turn is shown next to it; the books are
// right only if both agree.
// Prices: <data directory>/prices.json or the file given with --prices,
// {"model name": {"currency": "CNY", "input": per million tokens, "output": …, "cacheRead": …, "cacheWrite": …}}
// The model name is the one in the request (such as deepseek-v4.1-flash). Models without a price have no cost.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { byModel, type SdkTurnUsage, sdkUsage } from '../executor/index.ts';
import { createUsageLedger, type Tokens, type UsageRecord } from '../gateway/index.ts';
import { plural, tr } from '../lang/index.ts';
import { AccessHistory } from '../policy/index.ts';
import { type PastTurn, pastTurns } from '../session/index.ts';
import type { State } from './state.ts';

interface Price {
  currency?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** How much a model used in one turn. */
export interface ModelUse extends Tokens {
  model: string;
  /** The model name the provider really returned, only there if it differs from the requested one. */
  served?: string;
  searches: number;
  cost: number | undefined;
}

export interface TurnUsage extends Tokens {
  sessionKey: string;
  turnId: number;
  /** When this turn joined the queue. */
  at: string;
  commander: string;
  group: string;
  /** Which bot's; missing for the first one (D-88). */
  bot: string | undefined;
  requests: number;
  /** The number of web searches; providers charge for them separately, so they are not part of the cost. */
  searches: number;
  cost: number | undefined;
  currency: string;
  /** Which models were really used, most used first. Older direct-mode tasks have no record. */
  models: ModelUse[];
  sdk: Tokens | undefined;
}

const KEYS = ['input', 'output', 'cacheRead', 'cacheCreation'] as const;
const NONE: Tokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

function add(list: Tokens[]): Tokens {
  const sum = { ...NONE };
  for (const t of list) for (const k of KEYS) sum[k] += t[k];
  return sum;
}

/** Cache hit rate: input read from the cache / all input (including what was written to the cache). */
export const hitRate = (t: Tokens) => {
  const all = t.input + t.cacheRead + t.cacheCreation;
  return all ? t.cacheRead / all : 0;
};

function cost(r: UsageRecord, prices: Record<string, Price>): number | undefined {
  const p = prices[r.model];
  if (!p) return undefined;
  const m = 1_000_000;
  return (
    (r.input * (p.input ?? 0) +
      r.output * (p.output ?? 0) +
      r.cacheRead * (p.cacheRead ?? p.input ?? 0) +
      r.cacheCreation * (p.cacheWrite ?? p.input ?? 0)) /
    m
  );
}

export const size = (t: Tokens) => t.input + t.cacheRead + t.cacheCreation + t.output;
const ranked = (list: ModelUse[]) => list.sort((a, b) => size(b) - size(a));

/** Adds a request to its model. */
function addTo(models: ModelUse[], r: UsageRecord, c: number | undefined) {
  const m: ModelUse = models.find((x) => x.model === r.model) ?? { model: r.model, ...NONE, searches: 0, cost: 0 };
  if (!models.includes(m)) models.push(m);
  if (r.servedModel && r.servedModel !== r.model) m.served = r.servedModel;
  m.searches += r.searches;
  for (const k of KEYS) m[k] += r[k];
  m.cost = c === undefined || m.cost === undefined ? undefined : m.cost + c;
}

function allTurns(db: State['db']): PastTurn[] {
  try {
    return pastTurns(db, { limit: -1 });
  } catch {
    return [];
  }
}

/**
 * One row per turn. The group and time come from the turns recorded by the session layer; the ledger itself only knows
 * sessions, turns and who gave the command. only: just these turns; otherwise all.
 */
export function usageByTurn(
  { db, dataDir }: Pick<State, 'db' | 'dataDir'>,
  prices: Record<string, Price>,
  only?: PastTurn[],
): TurnUsage[] {
  const turns = new Map((only ?? allTurns(db)).map((t) => [t.id, t]));
  const out = new Map<string, TurnUsage>();
  for (const r of createUsageLedger(db).rows(only ? { turnIds: [...turns.keys()] } : {})) {
    const k = `${r.sessionKey}/${r.turnId}`;
    let t = out.get(k);
    if (!t) {
      t = {
        sessionKey: r.sessionKey,
        turnId: r.turnId,
        commander: r.commander,
        at: turns.get(r.turnId)?.createdAt ?? '',
        group: turns.get(r.turnId)?.group ?? '',
        bot: turns.get(r.turnId)?.bot,
        requests: 0,
        searches: 0,
        ...NONE,
        cost: 0,
        currency: prices[r.model]?.currency ?? '',
        models: [],
        sdk: undefined,
      };
      out.set(k, t);
    }
    t.requests++;
    t.searches += r.searches;
    for (const k of KEYS) t[k] += r[k];
    const c = cost(r, prices);
    addTo(t.models, r, c);
    t.cost = c === undefined || t.cost === undefined ? undefined : t.cost + c;
  }
  for (const t of out.values()) ranked(t.models);
  const sdk = sdkRows(dataDir);
  for (const t of turns.values()) {
    const k = `${t.sessionKey}/${t.id}`;
    if (!out.has(k)) out.set(k, ownCount(sdk(t.sessionKey, t.id), t));
  }
  return [...out.values()].filter((t) => t.requests);
}

/**
 * Direct mode does not go through the relay, so the agent's own count is used, with the cost by its own price list
 * (D-63).
 */
function ownCount(rows: SdkTurnUsage[], t: PastTurn): TurnUsage {
  const models = byModel(rows.flatMap((u) => u.models ?? [])).map(({ costUsd, ...m }) => ({ ...m, cost: costUsd }));
  // The count by model includes subagents and is more complete; older ones do not have it and use the main agent's.
  const own = add(rows.every((u) => u.models) ? models : rows);
  return {
    sessionKey: t.sessionKey,
    turnId: t.id,
    commander: `${t.commander.channel}:${t.commander.id}`,
    at: t.createdAt,
    group: t.group,
    bot: t.bot,
    requests: rows.reduce((n, u) => n + u.requests, 0),
    searches: models.reduce((n, m) => n + m.searches, 0),
    ...own,
    cost: rows.reduce((n, u) => n + u.costUsd, 0),
    currency: 'USD',
    models: ranked(models),
    sdk: own,
  };
}

/** What the agent counted for a turn. The turns of a session share a file, which is read only once. */
function sdkRows(dataDir: string): (sessionKey: string, turnId: number) => SdkTurnUsage[] {
  const read = new Map<string, Map<number, SdkTurnUsage[]>>();
  return (key, turnId) => {
    const known = read.get(key) ?? Map.groupBy(sdkUsage(dataDir, key), (u) => u.turnId);
    read.set(key, known);
    return known.get(turnId) ?? [];
  };
}

/**
 * Splits a task that used several models into one row each, counting only that model; those without a recorded model
 * stay as they are.
 */
export const perModel = (turns: TurnUsage[]): TurnUsage[] =>
  turns.flatMap((t) => (t.models.length ? t.models.map((m): TurnUsage => ({ ...t, ...m, models: [m] })) : [t]));

const same = (a: Tokens, b: Tokens | undefined) =>
  !!b && a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead;

/** The one at the top level of the configuration. */
const FIRST_BOT = tr`First bot`;

function formatUsage(turns: TurnUsage[], names: (key: string) => string): string {
  const money = (t: TurnUsage) =>
    t.cost === undefined ? tr`no price set` : `${t.cost.toFixed(4)} ${t.currency}`.trim();
  const lines = [
    tr`Task | Group | Requester | Requests | Web searches | Input | Cache read | Cache write | Output | Hit rate | Cost | Model | SDK check`,
  ];
  for (const t of turns) {
    const check = !t.sdk
      ? tr`no SDK record`
      : same(t, t.sdk)
        ? tr`matches`
        : tr`differs (SDK input ${t.sdk.input}, cache read ${t.sdk.cacheRead}, output ${t.sdk.output})`;
    lines.push(
      [
        `${t.sessionKey}#${t.turnId}`,
        t.group,
        t.commander,
        t.requests,
        t.searches,
        t.input,
        t.cacheRead,
        t.cacheCreation,
        t.output,
        `${(hitRate(t) * 100).toFixed(1)}%`,
        money(t),
        t.models.map((m) => m.model).join(tr`, `) || tr`unknown`,
        check,
      ].join(' | '),
    );
  }
  const tokens = (x: Tokens) =>
    tr`input ${x.input}, cache read ${x.cacheRead}, cache write ${x.cacheCreation}, output ${x.output}, hit rate ${(hitRate(x) * 100).toFixed(1)}%`;
  const total = (list: { requests?: number; searches: number }[], k: 'requests' | 'searches') =>
    list.reduce((n, t) => n + (t[k] ?? 0), 0);
  const parts: [string, (t: TurnUsage) => string][] = [
    [tr`By requester`, (t) => t.commander],
    [tr`By group`, (t) => t.group],
  ];
  // Not needed with only one bot.
  if (turns.some((t) => t.bot)) parts.push([tr`By bot`, (t) => (t.bot ? names(`bot:${t.bot}`) : FIRST_BOT)]);
  for (const [label, key] of parts) {
    lines.push('', tr`${label}:`);
    for (const [k, l] of Map.groupBy(turns, key)) {
      lines.push(
        tr`  ${k || tr`(none)`}: ${total(l, 'requests')} ${plural(total(l, 'requests'), 'request')}, ${total(l, 'searches')} web ${plural(total(l, 'searches'), 'search', 'searches')}, ${tokens(add(l))}`,
      );
    }
  }
  lines.push('', tr`By model:`);
  for (const [k, l] of Map.groupBy(perModel(turns), (t) => t.models[0]?.model ?? '')) {
    lines.push(
      tr`  ${k || tr`unknown`}: ${l.length} ${plural(l.length, 'task')}, web searches: ${total(l, 'searches')}, ${tokens(add(l))}`,
    );
  }
  return lines.join('\n');
}

export function loadPrices(path: string): Record<string, Price> {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, Price>) : {};
}

/** What team-harness usage prints. */
export function usageReport(state: Pick<State, 'db' | 'dataDir'>, prices?: string): string {
  const { dataDir } = state;
  const turns = usageByTurn(state, loadPrices(prices ? resolve(prices) : resolve(dataDir, 'prices.json')));
  const { nameOf } = new AccessHistory(state.db);
  const sdk = sdkRows(dataDir);
  const totals = (t: TurnUsage) => {
    const rows = sdk(t.sessionKey, t.turnId);
    return rows.length ? add(rows) : undefined;
  };
  return formatUsage(
    turns.map((t) => ({ ...t, sdk: t.sdk ?? totals(t) })),
    nameOf,
  );
}
