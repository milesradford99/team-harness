// Read-only PostgreSQL queries. One connection, one read-only transaction and one statement each time.
import pg from 'pg';
import { tr } from '../../lang/index.ts';
import { env, type Input, serve } from './io.ts';
import { limitOf, output, TIMEOUT_MS, tls } from './sql.ts';

/**
 * Dates, numbers and so on are output exactly as the database writes them, without going through JS types, so no
 * precision is lost.
 */
const types = { getTypeParser: () => (v: string) => v };

async function run(sql: string, values: string[], limit: number): Promise<string> {
  const client = new pg.Client({
    host: env('DB_HOST'),
    port: Number(env('DB_PORT')),
    database: env('DB_NAME'),
    user: env('DB_USER'),
    password: env('DB_PASSWORD'),
    ssl: tls(),
    connectionTimeoutMillis: 10_000,
    statement_timeout: TIMEOUT_MS,
    application_name: 'team-harness',
  });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    // Uses the extended protocol: only one statement at a time, so nobody can commit the transaction first and then
    // write.
    const ask = (text: string, v: string[] = []) => {
      const q: pg.QueryArrayConfig & { queryMode: 'extended' } = {
        ...{ text, values: v, types },
        ...{ rowMode: 'array', queryMode: 'extended' },
      };
      return client.query<unknown[]>(q);
    };
    // Queries are read with a cursor, so however large the table, only the rows to show are fetched; EXPLAIN, SHOW and
    // the like cannot use a cursor, but their results are small anyway.
    const cursor = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/|\()*(?:select|with|values|table)\b/i.test(sql);
    if (cursor) await ask(`DECLARE th NO SCROLL CURSOR FOR ${sql.replace(/;\s*$/, '')}`, values);
    const r = await ask(cursor ? `FETCH ${limit + 1} FROM th` : sql, cursor ? [] : values);
    return output(
      r.fields.map((f) => f.name),
      r.rows,
      limit,
    );
  } finally {
    await client.end().catch(() => {});
  }
}

const TABLES = `SELECT n.nspname || '.' || c.relname AS "table",
  CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE 'table' END AS kind,
  CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS approx_rows, obj_description(c.oid) AS comment
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY 1`;
const COLUMNS = `SELECT a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type,
  CASE WHEN a.attnotnull THEN 'not null' ELSE '' END AS "null", col_description(a.attrelid, a.attnum) AS comment
FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`;

await serve({
  query: (i: Input) => run(String(i.sql), [], limitOf(i)),
  async schema(i) {
    if (i.table === undefined) return run(TABLES, [], 5000);
    const out = await run(COLUMNS, [String(i.table)], 5000);
    if (!out.includes('\n'))
      throw new Error(tr`There is no table named ${String(i.table)}, or this account has no permission`);
    return out;
  },
});
