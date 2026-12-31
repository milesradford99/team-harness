// Read-only MySQL queries. One connection and one read-only transaction each time; by default the driver accepts a
// single statement.
import { createConnection } from 'mysql2/promise';
import { tr } from '../../lang/index.ts';
import { env, type Input, serve } from './io.ts';
import { limitOf, output, TIMEOUT_MS, tls } from './sql.ts';

async function run(sql: string, values: string[], limit: number): Promise<string> {
  const ssl = tls();
  const c = await createConnection({
    host: env('DB_HOST'),
    port: Number(env('DB_PORT')),
    database: env('DB_NAME'),
    user: env('DB_USER'),
    password: env('DB_PASSWORD'),
    ...(ssl ? { ssl } : {}),
    connectTimeout: 10_000,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    rowsAsArray: true,
    // The driver's LOAD DATA LOCAL can read files on this machine and is not needed.
    flags: ['-LOCAL_FILES'],
  });
  try {
    await c.query('SET SESSION TRANSACTION READ ONLY');
    await c.query('SET SESSION sql_select_limit = ?', [limit + 1]);
    // In MariaDB the time limit has another name and is in seconds.
    await c
      .query('SET SESSION max_execution_time = ?', [TIMEOUT_MS])
      .catch(() => c.query('SET SESSION max_statement_time = ?', [TIMEOUT_MS / 1000]));
    await c.query('START TRANSACTION READ ONLY');
    const [rows, fields] = await c.query({ sql, values, timeout: TIMEOUT_MS + 5000 });
    const columns = (fields ?? []).map((f) => f.name);
    return output(columns, columns.length ? (rows as unknown as unknown[][]) : [], limit);
  } finally {
    c.destroy();
  }
}

const TABLES = `SELECT table_name AS \`table\`, table_type AS kind, table_rows AS approx_rows, table_comment AS comment
FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1`;
const COLUMNS = `SELECT column_name AS \`column\`, column_type AS type, IF(is_nullable = 'NO', 'not null', '') AS \`null\`, column_comment AS comment
FROM information_schema.columns WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? ORDER BY ordinal_position`;

await serve({
  query: (i: Input) => run(String(i.sql), [], limitOf(i)),
  async schema(i) {
    if (i.table === undefined) return run(TABLES, [], 5000);
    const [table, schema = null] = String(i.table).split('.').reverse();
    const out = await run(COLUMNS, [schema, table] as string[], 5000);
    if (!out.includes('\n'))
      throw new Error(tr`There is no table named ${String(i.table)}, or this account has no permission`);
    return out;
  },
});
