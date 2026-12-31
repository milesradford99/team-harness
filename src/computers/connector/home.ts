// The directory of the connector on the computer: ~/.team-harness-computer. Everything is in there, and deleting it
// uninstalls it.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Certified } from '../certificate.ts';
import type { Platform } from './pins.ts';

export const HOME = homedir();
export const ROOT = join(HOME, '.team-harness-computer');
export const TASKS = join(ROOT, 'tasks');
/** The agent's own settings and conversations, separate from any Claude Code already on this computer. */
export const CLAUDE_HOME = join(ROOT, 'claude');
export const PLATFORM = `${process.platform}-${process.arch}` as Platform;
/**
 * The script for connecting again, written by the installation script (install.ts). Messages use `~`, so it can be
 * copied as it is.
 */
export const START = '~/.team-harness-computer/connect.command';
const PROGRAM = join(ROOT, 'program');

export interface Pairing extends Certified {
  /** The address and certificate of the service. Connects only to it and accepts only this certificate. */
  host: string;
  port: number;
  server: string;
  owner: string;
}

const FILE = join(ROOT, 'pairing.json');

export const readPairing = (): Pairing | undefined =>
  existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Pairing) : undefined;

/** It holds the private key of this computer. On Windows the permissions of the user directory protect it. */
export function savePairing(p: Pairing) {
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  rmSync(`${FILE}.new`, { force: true });
  writeFileSync(`${FILE}.new`, JSON.stringify(p), { mode: 0o600 });
  renameSync(`${FILE}.new`, FILE);
}

export const programVersion = () => JSON.parse(readFileSync(join(PROGRAM, 'version.json'), 'utf8')) as string;

/**
 * Switches to the version the service sent. Only replaced once written completely, then it exits and the start script
 * starts it again.
 */
export function swapProgram(files: Record<string, string>) {
  const [next, old] = [`${PROGRAM}.new`, `${PROGRAM}.old`];
  for (const d of [next, old]) rmSync(d, { recursive: true, force: true });
  for (const [name, text] of Object.entries(files)) {
    const path = join(next, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  renameSync(PROGRAM, old);
  renameSync(next, PROGRAM);
  rmSync(old, { recursive: true, force: true });
}
