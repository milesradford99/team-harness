// Usage per turn as counted by the agent itself: for comparing with the records of the model relay, not the basis for
// accounting (INV-05 goes by the relay). Direct mode does not go through the relay and only has this (D-63). It is in
// sdk-usage.jsonl in the root of the session directory, where the sandbox can neither read nor change it, one line per
// turn.
import { appendFileSync, readFileSync } from 'node:fs';
import { sessionPaths } from './session-dir.ts';

/** How much one model used. */
export interface ModelSpend {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  searches: number;
  /** Cost by the agent's own price list; wrong for other providers' models and only a rough guide. */
  costUsd: number;
}

export interface SdkTurnUsage {
  turnId: number;
  /** The main agent's own, without subagents. */
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  costUsd: number;
  /** How many times the model was called in this turn. */
  requests: number;
  /** Which models were really used in this turn, including subagents. Missing in older records. */
  models?: ModelSpend[];
  /** Claude Code reports totals for the whole session so far; keep them so that the next turn can subtract them. */
  total?: { session: string; models: ModelSpend[] };
}

/** Fields of the SDK's result message (only those needed). */
interface ResultLike {
  session_id: string;
  usage?: Record<string, unknown>;
  num_turns?: number;
  modelUsage?: Record<
    string,
    {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
      webSearchRequests: number;
      costUSD: number;
    }
  >;
}

const COUNTS = ['input', 'output', 'cacheRead', 'cacheCreation', 'searches', 'costUsd'] as const;
const each = (f: (k: (typeof COUNTS)[number]) => number) =>
  Object.fromEntries(COUNTS.map((k) => [k, f(k)])) as Omit<ModelSpend, 'model'>;

const sum = (list: ModelSpend[]) => each((k) => list.reduce((n, m) => n + m[k], 0));

/** Adds up entries of the same model. */
export const byModel = (list: ModelSpend[]): ModelSpend[] =>
  [...Map.groupBy(list, (m) => m.model)].map(([model, l]) => ({ model, ...sum(l) }));

/**
 * When an earlier session continues, the SDK's modelUsage goes on from the totals stored in the transcript (tested, and
 * stated in the types), so subtract the previous ones. If the previous turn did not end normally, what it used counts
 * in this one; so does what was used during a takeover in a terminal.
 */
function since(now: ModelSpend[], before: ModelSpend[]): ModelSpend[] | undefined {
  const old = new Map(before.map((m) => [m.model, m]));
  const spent = now.map((m) => ({ model: m.model, ...each((k) => m[k] - (old.get(m.model)?.[k] ?? 0)) }));
  // Less than last time: the totals did not carry on, so there is nothing to subtract from.
  if (spent.some((m) => m.input < 0 || m.output < 0) || now.length < before.length) return undefined;
  return spent.filter((m) => COUNTS.some((k) => m[k] > 0));
}

/**
 * resumed: an earlier session continues. Earlier versions did not keep totals, so in the first turn continued from one
 * of those, usage per model cannot be told apart.
 */
export function recordSdkUsage(path: string, turnId: number, m: ResultLike, resumed: boolean) {
  const u = m.usage ?? {};
  const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0);
  const now = Object.entries(m.modelUsage ?? {}).map(([model, s]) => ({
    model,
    input: s.inputTokens,
    output: s.outputTokens,
    cacheRead: s.cacheReadInputTokens,
    cacheCreation: s.cacheCreationInputTokens,
    searches: s.webSearchRequests,
    costUsd: s.costUSD,
  }));
  const rows = read(path);
  const before = rows.findLast((r) => r.total?.session === m.session_id)?.total?.models;
  const models = before || !resumed ? since(now, before ?? []) : undefined;
  // Earlier versions kept the total in costUsd.
  const old = before ? undefined : rows.at(-1)?.costUsd;
  const all = sum(now).costUsd;
  recordUsage(path, {
    turnId,
    input: n('input_tokens'),
    output: n('output_tokens'),
    cacheRead: n('cache_read_input_tokens'),
    cacheCreation: n('cache_creation_input_tokens'),
    costUsd: models ? sum(models).costUsd : Math.max(0, all - (old ?? all)),
    requests: m.num_turns ?? 0,
    ...(models ? { models } : {}),
    // The totals are empty in the result of a failed start; that does not mean starting from zero.
    total: { session: m.session_id, models: now.length ? now : (before ?? []) },
  });
}

/** Counted for each request by the agent, as Pi does. */
export function recordSpent(path: string, turnId: number, list: ModelSpend[]) {
  if (!list.length) return;
  const { searches: _, ...rest } = sum(list);
  recordUsage(path, { turnId, ...rest, requests: list.length, models: byModel(list) });
}

const recordUsage = (path: string, row: SdkTurnUsage) => appendFileSync(path, `${JSON.stringify(row)}\n`);

function read(path: string): SdkTurnUsage[] {
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as SdkTurnUsage);
}

/**
 * SDK usage per turn of a session. A turn that was retried (in a new session) has two lines; together they are the
 * turn.
 */
export const sdkUsage = (dataDir: string, sessionKey: string): SdkTurnUsage[] =>
  read(sessionPaths(dataDir, sessionKey).sdkUsage);
