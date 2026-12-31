// What the built-in tool programs share: reading arguments, exiting with an error, writing CSV. They all run in the
// sandbox of the tool process, not in the service.
import { text } from 'node:stream/consumers';
import { tr } from '../../lang/index.ts';

export type Input = Record<string, string | number | boolean | object | undefined>;

export const env = (name: string) => process.env[name] ?? '';

/**
 * The exit code when the other side rejects the token: the request was not carried out and can be repeated with another
 * token (run.ts).
 */
export const REFUSED = 77;

/**
 * The action name is the last argument and its arguments are JSON on standard input. Errors go to standard error with
 * exit code 1.
 */
export async function serve(actions: Record<string, (input: Input) => Promise<string>>) {
  try {
    const name = process.argv.at(-1) ?? '';
    const act = actions[name];
    if (!act) throw new Error(tr`There is no action named ${name}`);
    const out = await act(JSON.parse(await text(process.stdin)) as Input);
    process.stdout.write(out.endsWith('\n') || !out ? out : `${out}\n`, () => process.exit(0));
  } catch (e) {
    // When connecting fails, the reason is in cause and the outer message is just "fetch failed".
    const { message, cause, code } = e as Error & { cause?: Error; code?: unknown };
    const exit = code === 401 ? REFUSED : 1;
    process.stderr.write(`${message}${cause?.message ? tr`: ${cause.message}` : ''}\n`, () => process.exit(exit));
  }
}

const cell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s =
    v instanceof Date
      ? v.toISOString()
      : Buffer.isBuffer(v)
        ? `\\x${v.toString('hex')}`
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export const csv = (columns: string[], rows: unknown[][]) =>
  [columns, ...rows].map((r) => r.map(cell).join(',')).join('\n');
