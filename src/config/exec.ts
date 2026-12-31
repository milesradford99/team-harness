// Runs an external program and waits for it to finish. Used when updating: installing dependencies, building, fetching
// code.
import { execFile } from 'node:child_process';
import { tr } from '../lang/index.ts';

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
}

/** Returns standard output; on failure the error has the last lines it printed. */
export function exec(cmd: string, args: string[], o: ExecOptions = {}): Promise<string> {
  const { cwd, env, timeoutMs = 60_000, signal } = o;
  const options = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs } as const;
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { ...options, ...(cwd ? { cwd } : {}), ...(env ? { env } : {}), ...(signal ? { signal } : {}) },
      (e, stdout, stderr) => {
        if (!e) return resolve(stdout.trim());
        if (e.killed && !signal?.aborted)
          return reject(new Error(tr`${cmd} ran for more than ${timeoutMs / 1000} seconds`));
        const said = (stderr.trim() || stdout.trim() || e.message).split('\n').slice(-15).join('\n');
        reject(new Error(said));
      },
    );
  });
}
