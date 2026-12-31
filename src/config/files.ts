// Small files in the data directory that only the service reads: readable and writable by this user only and always
// replaced as a whole, so a power failure never leaves half a file.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tr } from '../lang/index.ts';

/** Reads a JSON object; returns undefined if there is no such file. */
export function readPrivateJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  // If other users can read it, it is no longer a secret.
  if (statSync(path).mode & 0o077) throw new Error(tr`The permissions of ${path} are too wide; run chmod 600 ${path}.`);
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(path, 'utf8'));
  } catch {}
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new Error(tr`The content of ${path} must be a JSON object.`);
  return v as Record<string, unknown>;
}

export function writePrivateJson(path: string, value: object) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
