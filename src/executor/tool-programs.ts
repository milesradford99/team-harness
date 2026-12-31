// Official command lines used by tools (D-79): downloaded from fixed addresses, verified by checksum and kept in
// programs/ of the data directory. They are not taken from the shared environment: the team's script decides what is
// installed there, and programs running in it must not get credentials (INV-17).
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type { Program } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { unzip } from './unzip.ts';

const TIMEOUT_MS = 10 * 60_000;
/**
 * Delete after this long without use. Keeping them for a while avoids downloading again after rolling back the service;
 * deleting too early only means one more download.
 */
const UNUSED_MS = 30 * 24 * 60 * 60_000;

/** The directory the program is in after unpacking. */
export const binOf = (dataDir: string, p: Program) => join(dataDir, 'programs', p.sha256, p.bin ?? '');

async function fetchOne(dataDir: string, p: Program) {
  const home = join(dataDir, 'programs');
  const into = join(home, p.sha256);
  if (existsSync(into)) return utimesSync(into, new Date(), new Date());
  const { host, pathname } = new URL(p.url);
  const name = basename(pathname);
  const res = await fetch(p.url, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((e: Error & { cause?: Error }) => {
    throw new Error(tr`Cannot download ${name} from ${host}: ${e.cause?.message || e.message}`);
  });
  if (!res.ok) throw new Error(tr`Cannot download ${name} from ${host}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(body).digest('hex') !== p.sha256)
    throw new Error(tr`The checksum of ${name} does not match the declared one, so it was not used`);
  // Prepare it next to the target and rename it when done: an interruption leaves nothing half finished, and the
  // service and a command can download at the same time.
  const part = join(home, `.${randomBytes(6).toString('hex')}`);
  mkdirSync(part, { recursive: true });
  try {
    if (/\.(?:tar\.gz|tgz)$/.test(name)) {
      const r = spawnSync(
        'tar',
        ['-xzf', '-', '--no-same-owner', '--no-same-permissions', '--delay-directory-restore', '-C', part],
        {
          input: body,
        },
      );
      // Some npm archives give directories the mode 0664, without the execute bit, so add it after unpacking.
      spawnSync('chmod', ['-R', 'u+rwX', part]);
      if (r.status !== 0) throw new Error(tr`Cannot unpack ${name}: ${r.error?.message ?? String(r.stderr)}`);
    } else if (/\.(?:zip|whl)$/.test(name)) {
      unzip(body, part);
    } else {
      writeFileSync(join(part, name), body);
      chmodSync(join(part, name), 0o755);
    }
    if (!existsSync(into)) renameSync(part, into);
  } finally {
    if (existsSync(part)) {
      spawnSync('chmod', ['-R', 'u+rwX', part]);
      rmSync(part, { recursive: true, force: true });
    }
  }
}

/** Old programs left over from upgrades, disabling and removal are deleted after 30 days without use. */
export function tidyPrograms(dataDir: string, keep: Program[]) {
  const home = join(dataDir, 'programs');
  if (!existsSync(home)) return;
  const kept = new Set(keep.map((p) => p.sha256));
  for (const name of readdirSync(home)) {
    const at = join(home, name);
    if (!kept.has(name) && Date.now() - statSync(at).mtimeMs > UNUSED_MS) rmSync(at, { recursive: true, force: true });
  }
}

/** The same one is only downloaded once at a time. */
export function createPrograms(dataDir: string) {
  const running = new Map<string, Promise<void>>();
  const one = (p: Program) => {
    const going = running.get(p.sha256) ?? fetchOne(dataDir, p).finally(() => running.delete(p.sha256));
    running.set(p.sha256, going);
    return going;
  };
  return async (programs: Program[]) => void (await Promise.all(programs.map(one)));
}
