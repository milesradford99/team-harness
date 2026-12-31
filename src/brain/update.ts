// Updates, rollbacks (D-76) and trying out branches (D-94), shared by the commands and the web pages: fetches a new
// version, installs it, makes a backup, switches and restarts the service; if it does not start, switches back.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { outside } from '../computers/index.ts';
import {
  nodeIsEnough,
  type Release,
  type Source,
  serviceUses,
  settingsFile,
  type Trial,
  type Version,
  type Versions,
} from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { fitsOutside, updateOutside } from './outside.ts';
import { boot } from './service.ts';
import type { State } from './state.ts';
import type { Runner } from './web/context.ts';

export interface Updating {
  state: State;
  runner: Runner;
  versions: Versions;
  source: Source;
  /** Which step it is at. */
  say: (step: string) => void;
  signal?: AbortSignal;
}

/**
 * If the new version's service has not reported that it works after this long and is not starting either, it counts as
 * failed.
 */
const START_SECONDS = 60;
const BACKUPS = 3;

export const backupsIn = (dataDir: string) => join(dataDir, 'backups');

/**
 * Keeps a copy of the database and the configuration before an update. A rollback does not use it, since going back
 * would revive access that was withdrawn. home: the version normally used; its latest copy is kept however many
 * versions are tried.
 */
function backup({ dataDir, db }: State, from: Version, home: string | undefined) {
  const dir = backupsIn(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
  const file = join(dir, `${stamp}-${from.id}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
  const configOf = (db: string) => db.replace(/\.db$/, '.config.json');
  if (existsSync(settingsFile(dataDir))) {
    copyFileSync(settingsFile(dataDir), configOf(file));
    chmodSync(configOf(file), 0o600);
  }
  const all = readdirSync(dir)
    .filter((f) => f.endsWith('.db'))
    .sort();
  const kept = all.findLast((f) => f.endsWith(`-${home}.db`));
  for (const old of all.slice(0, -BACKUPS)) {
    if (old === kept) continue;
    rmSync(join(dir, old));
    rmSync(configOf(join(dir, old)), { force: true });
  }
}

/**
 * Switches to id and restarts the service; if it does not start, switches back and throws the reason. Returns warnings
 * to show to people.
 */
async function change({ state, runner, versions, say }: Updating, id: string): Promise<string[]> {
  const from = versions.current;
  versions.use(id);
  if (!runner.installed()) return [tr`The system service is not installed. Restart the running service by hand.`];
  say(tr`Restarting the service`);
  try {
    return (await boot(state, runner, { seconds: START_SECONDS, patient: true })).notes;
  } catch (e) {
    const why = (e as Error).message;
    if (!from) throw e;
    say(tr`Version ${id} did not start; going back to ${from.id}`);
    versions.use(from.id);
    const again = await boot(state, runner, { seconds: START_SECONDS, patient: true }).then(
      () => tr`Went back to ${from.id}, and the service is running.`,
      () => tr`Went back to ${from.id}, but the service still does not start. Check the configuration and the log.`,
    );
    throw new Error(tr`Version ${id} did not start. ${again}\n${why}`);
  }
}

export interface Changed {
  to: Version;
  notes: string[];
}

/** Installs v and switches to it. trial: only trying out this branch, so it remembers what to switch back to. */
export async function update(o: Updating, v: Release, trial?: Omit<Trial, 'from'>): Promise<Changed> {
  const { state, versions, source, say, signal } = o;
  const { current: from, home } = versions;
  if (v.id === from?.id) throw new Error(tr`Version ${v.id} is already in use.`);
  if (!nodeIsEnough(v.node)) {
    throw new Error(
      tr`Version ${v.id} needs Node.js ${v.node?.replaceAll('||', tr` or `)}, but this is ${process.versions.node}. Upgrade Node.js, then run team-harness again.`,
    );
  }
  const release = versions.lock();
  try {
    const had = versions.find(v.id) !== undefined;
    const marked = trial && home ? { ...trial, from: home.id } : undefined;
    // A branch being tried out does not change the program outside (D-122).
    if (outside() && !trial) {
      say(tr`Updating the program on this computer`);
      await updateOutside(state.dataDir, signal);
    }
    const fits = () => fitsOutside(state.dataDir, () => versions.protocol(v.id), trial?.branch);
    if (had) {
      fits();
      versions.label(v.id, marked);
    } else {
      say(tr`Downloading the source`);
      await source.take(v, versions.staging);
      say(tr`Installing dependencies and building, usually 1 to 3 minutes`);
      const { id, version, commit, subject, at } = v;
      await versions.add({ id, version, commit, subject, at, ...(marked ? { trial: marked } : {}) }, signal);
      try {
        fits();
      } catch (e) {
        versions.remove(v.id);
        throw e;
      }
    }
    signal?.throwIfAborted();
    if (from) {
      say(tr`Backing up the database and configuration`);
      backup(state, from, home?.id);
    }
    try {
      const notes = await change(o, v.id);
      versions.prune(serviceUses);
      return { to: versions.current as Version, notes };
    } catch (e) {
      // One that does not start is not kept, or it could be chosen for a rollback later; once fixed, an update is a new
      // commit anyway.
      if (!had) versions.remove(v.id);
      throw e;
    }
  } finally {
    release();
  }
}

/** Switches to another installed version, without using the network. */
export async function rollback(o: Omit<Updating, 'source'>, id: string): Promise<Changed> {
  const { versions } = o;
  const to = versions.find(id);
  if (!to) throw new Error(tr`Version ${id} is not installed.`);
  if (id === versions.current?.id) throw new Error(tr`Version ${id} is already in use.`);
  const release = versions.lock();
  try {
    if (to.trial && versions.home) versions.label(id, { ...to.trial, from: versions.home.id });
    return { to, notes: await change(o as Updating, id) };
  } finally {
    release();
  }
}
