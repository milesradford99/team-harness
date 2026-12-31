// Backup archives (D-120): made with the system's tar.
import { execFile } from 'node:child_process';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';

const tar = (args: string[]) =>
  promisify(execFile)('tar', args).catch((e: Error & { stderr?: string }) => {
    throw new Error(e.stderr?.trim() || e.message);
  });

/**
 * from says which entries to take from which directory. Only gets its real name when complete, so an interruption
 * leaves nothing behind that looks fine.
 */
export async function pack(file: string, from: [dir: string, names: string[]][]): Promise<void> {
  const tmp = `${file}.partial`;
  try {
    writeFileSync(tmp, '', { mode: 0o600 });
    await tar(['-czf', tmp, ...from.flatMap(([dir, names]) => (names.length ? ['-C', dir, ...names] : []))]);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export const unpack = async (file: string, dir: string): Promise<void> => void (await tar(['-xzf', file, '-C', dir]));
