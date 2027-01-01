// The usage ledger model_usage: one row for each Messages request the model relay forwards, attributed by the gateway's
// one-time tag (INV-05, INV-07).
// Only token counts are recorded, no amounts of money: those are computed from the price list when asked, so changing
// prices does not touch history.
import type { DatabaseSync } from 'node:sqlite';

/** The token counts of a model request, with the same fields as usage in the Anthropic Messages API. */
export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

const ZERO: Tokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

export interface UsageRecord extends Tokens {
  sessionKey: string;
  turnId: number;
  commander: string;
  /** Requests of subagents carry `x-claude-code-agent-id`; empty for the main agent. */
  agentId: string;
  /** The model name written in the request (the price list goes by it). */
  model: string;
  /** The model name the upstream really answered with, to check whether the provider switched models. */
  servedModel: string;
  path: string;
  status: number;
  /** Milliseconds until the upstream's response headers. */
  ttfbMs: number;
  ms: number;
  /** How many web searches the provider made, which are billed separately (D-62). */
  searches: number;
  /** Which bot's session, empty for the first (D-88). */
  bot?: string | undefined;
}

export interface UsageLedger {
  record(r: UsageRecord): void;
  /** All records in insertion order (for tests and queries). */
  rows(where?: { sessionKey?: string; turnIds?: number[] }): UsageRecord[];
}

export function createUsageLedger(db: DatabaseSync): UsageLedger {
  db.exec(`CREATE TABLE IF NOT EXISTS model_usage (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    session_key TEXT NOT NULL,
    turn_id INTEGER NOT NULL,
    commander TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    model TEXT NOT NULL,
    served_model TEXT NOT NULL,
    path TEXT NOT NULL,
    status INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_creation_tokens INTEGER NOT NULL,
    ttfb_ms INTEGER NOT NULL,
    ms INTEGER NOT NULL
  )`);
  const columns = db.prepare('PRAGMA table_info(model_usage)').all();
  if (!columns.some((c) => c.name === 'searches'))
    db.exec('ALTER TABLE model_usage ADD COLUMN searches INTEGER NOT NULL DEFAULT 0');
  if (!columns.some((c) => c.name === 'bot')) db.exec('ALTER TABLE model_usage ADD COLUMN bot TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS model_usage_by_turn ON model_usage (session_key, turn_id)');
  // A session gets a new key when it is renewed, while the turn stays: pages look up by turn.
  db.exec('CREATE INDEX IF NOT EXISTS model_usage_of_turn ON model_usage (turn_id)');
  const insert = db.prepare(
    `INSERT INTO model_usage (session_key, turn_id, commander, agent_id, model, served_model, path, status,
       input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, ttfb_ms, ms, searches, bot)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return {
    record(r) {
      insert.run(
        r.sessionKey,
        r.turnId,
        r.commander,
        r.agentId,
        r.model,
        r.servedModel,
        r.path,
        r.status,
        r.input,
        r.output,
        r.cacheRead,
        r.cacheCreation,
        Math.round(r.ttfbMs),
        Math.round(r.ms),
        r.searches,
        r.bot ?? null,
      );
    },
    rows(where = {}) {
      // Only the conditions that are given, so that SQLite can use an index for them.
      const [sql, values] = [['true'], [] as string[]];
      if (where.sessionKey !== undefined) {
        sql.push('session_key = ?');
        values.push(where.sessionKey);
      }
      if (where.turnIds) {
        sql.push('turn_id IN (SELECT value FROM json_each(?))');
        values.push(JSON.stringify(where.turnIds));
      }
      const rows = db
        .prepare(`SELECT * FROM model_usage WHERE ${sql.join(' AND ')} ORDER BY id`)
        .all(...values) as Record<string, string | number>[];
      return rows.map((r) => ({
        sessionKey: String(r.session_key),
        turnId: Number(r.turn_id),
        commander: String(r.commander),
        agentId: String(r.agent_id),
        model: String(r.model),
        servedModel: String(r.served_model),
        path: String(r.path),
        status: Number(r.status),
        input: Number(r.input_tokens),
        output: Number(r.output_tokens),
        cacheRead: Number(r.cache_read_tokens),
        cacheCreation: Number(r.cache_creation_tokens),
        ttfbMs: Number(r.ttfb_ms),
        ms: Number(r.ms),
        searches: Number(r.searches),
        ...(r.bot ? { bot: String(r.bot) } : {}),
      }));
    },
  };
}

/**
 * Takes usage from the model's response: with streaming it is SSE, where message_start has the input and cache and
 * message_delta the accumulated output
 * (some providers also put the input in message_delta, which then counts); without streaming, usage is at the top level
 * of the JSON.
 */
export class UsageParser {
  readonly tokens: Tokens = { ...ZERO };
  servedModel = '';
  /**
   * The number of web searches: what usage reports, or, for providers that do not report it, the searches counted in
   * the response.
   */
  get searches(): number {
    return this.#reported ?? this.#seen;
  }
  #reported: number | undefined;
  #seen = 0;
  #buf = '';
  readonly #sse: boolean;
  #json = '';

  constructor(contentType: string) {
    this.#sse = contentType.includes('text/event-stream');
  }

  push(chunk: string) {
    if (!this.#sse) {
      // Without streaming the response is a single JSON. Keeps only the first 4 MB; normal responses are far smaller.
      if (this.#json.length < 4 * 1024 * 1024) this.#json += chunk;
      return;
    }
    this.#buf += chunk;
    for (let i = this.#buf.indexOf('\n\n'); i >= 0; i = this.#buf.indexOf('\n\n')) {
      this.#event(this.#buf.slice(0, i));
      this.#buf = this.#buf.slice(i + 2);
    }
  }

  end() {
    if (this.#sse) this.#event(this.#buf);
    else {
      const v = safeJson(this.#json) as
        | { model?: string; usage?: Record<string, unknown>; content?: unknown }
        | undefined;
      for (const b of Array.isArray(v?.content) ? v.content : []) this.#block(b);
      if (v?.model) this.servedModel = v.model;
      this.#take(v?.usage);
    }
  }

  #event(raw: string) {
    const data = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('\n');
    const ev = safeJson(data) as
      | {
          type?: string;
          message?: { model?: string; usage?: Record<string, unknown> };
          usage?: Record<string, unknown>;
          content_block?: unknown;
        }
      | undefined;
    if (ev?.type === 'message_start') {
      if (ev.message?.model) this.servedModel = ev.message.model;
      this.#take(ev.message?.usage);
    } else if (ev?.type === 'message_delta') this.#take(ev.usage);
    else if (ev?.type === 'content_block_start') this.#block(ev.content_block);
  }

  #block(b: unknown) {
    const { type, name } = (b ?? {}) as { type?: string; name?: string };
    if (type === 'server_tool_use' && name === 'web_search') this.#seen++;
  }

  #take(u: Record<string, unknown> | undefined) {
    if (!u) return;
    const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : undefined);
    this.tokens.input = n('input_tokens') ?? this.tokens.input;
    this.tokens.output = n('output_tokens') ?? this.tokens.output;
    this.tokens.cacheRead = n('cache_read_input_tokens') ?? this.tokens.cacheRead;
    this.tokens.cacheCreation = n('cache_creation_input_tokens') ?? this.tokens.cacheCreation;
    const tools = u.server_tool_use as { web_search_requests?: unknown } | null | undefined;
    if (typeof tools?.web_search_requests === 'number') this.#reported = tools.web_search_requests;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}
