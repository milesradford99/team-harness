// Backup and restore (D-120): one command packs everything into a file, another restores it into an empty data
// directory. The database is taken as a whole, so new tables need no change here.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ownKey, pack, unpack, Versions } from '../config/index.ts';
import { plural, tr } from '../lang/index.ts';
import { dropTemporary } from '../policy/index.ts';
import { settleRestored } from '../session/index.ts';
import { DEFAULT_DATA_DIR, dataDirProblem, SetupError, type State } from './state.ts';

/** What is taken from the data directory as it is: the settings and the repositories kept on this machine. */
const FILES = ['config.json', 'local'];

interface Manifest {
  at: string;
  version: string | undefined;
  /** For credentials only the names; a restore lists them to be entered again. */
  keys: string[];
}

/** Works in a temporary directory that is deleted whether it succeeds or not. */
async function within<T>(dir: string, work: (dir: string) => Promise<T>): Promise<T> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Writes the backup into the directory and returns the file. */
export async function saveBackup({ dataDir, db, secrets }: State, to: string): Promise<string> {
  // It is not created: if an external disk is not mounted, the backup would quietly go to the original disk.
  if (!existsSync(to)) throw new Error(tr`The directory ${resolve(to)} does not exist.`);
  const at = new Date().toLocaleString('sv-SE');
  const file = join(resolve(to), `team-harness-${at.replace(' ', '-').replaceAll(':', '')}.tar.gz`);
  await within(join(dataDir, 'backup.tmp'), async (tmp) => {
    db.prepare('VACUUM INTO ?').run(join(tmp, 'brain.db'));
    const copy = new DatabaseSync(join(tmp, 'brain.db'));
    // The login secrets of the task page are in the database and are credentials too, so they are left out (INV-01).
    copy.exec('DROP TABLE IF EXISTS task_page_links; DROP TABLE IF EXISTS task_page_devices; VACUUM');
    copy.close();
    const manifest: Manifest = { at, version: Versions.running, keys: secrets.list().map((k) => k.name) };
    writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(manifest));
    await pack(file, [
      [tmp, ['brain.db', 'manifest.json']],
      [dataDir, FILES.filter((f) => existsSync(join(dataDir, f)))],
    ]);
  });
  return file;
}

export async function backup(state: State, to: string): Promise<string> {
  const file = await saveBackup(state, to);
  return tr`Backed up to ${file}\nIncluded: task records, access, scheduled tasks, configuration, and projects kept on this machine.\nNot included: credentials and account logins, the agents' conversations, and the working directories of threads (including code that was not pushed).`;
}

export async function restore(target: string, from: string): Promise<string> {
  const dataDir = resolve(target);
  const problem = dataDirProblem(dataDir);
  if (problem) throw new SetupError(problem);
  if (existsSync(dataDir) && readdirSync(dataDir).length)
    throw new Error(
      tr`${dataDir} already contains data, which will not be overwritten. Stop the service and move this directory away first, or name another one with --data-dir.`,
    );
  return within(join(dataDir, 'restore.tmp'), async (tmp) => {
    await unpack(resolve(from), tmp);
    if (!existsSync(join(tmp, 'manifest.json')))
      throw new Error(tr`${from} is not a backup made by team-harness backup.`);
    const manifest: Manifest = JSON.parse(readFileSync(join(tmp, 'manifest.json'), 'utf8'));
    const db = new DatabaseSync(join(tmp, 'brain.db'));
    dropTemporary(db);
    const stopped = settleRestored(db);
    db.close();
    // The database comes last: if this is interrupted, the service will not start with half of the data.
    for (const name of [...FILES, 'brain.db'])
      if (existsSync(join(tmp, name))) renameSync(join(tmp, name), join(dataDir, name));
    return report(dataDir, manifest, stopped);
  });
}

function report(dataDir: string, { at, version, keys }: Manifest, stopped: number): string {
  const where = resolve(DEFAULT_DATA_DIR) === dataDir ? '' : ` --data-dir ${dataDir}`;
  const steps = [
    tr`Stop the old service. If two services are connected to the same Feishu app, messages go to one of them at random.`,
    keys.length &&
      tr`Enter the credentials again: ${keys.map((k) => `\n   team-harness key set ${k}${where}    ${ownKey(k) ?? ''}`.trimEnd()).join('')}`,
    tr`Check the admins and access: access withdrawn after the backup is valid again.`,
    tr`Start the service: team-harness service install${where}, then sign in to the model accounts and tools again in the admin console.`,
  ];
  return tr`Restored to ${dataDir}. Backup made at ${at}${version ? tr`, version ${version}` : ''}.\n${stopped ? tr`${stopped} ${plural(stopped, 'task that was', 'tasks that were')} unfinished at the time of the backup ${plural(stopped, 'has', 'have')} been interrupted and will not continue automatically.\n` : ''}\nBefore starting:\n${steps
    .filter(Boolean)
    .map((s, i) => `${i + 1}. ${s}`)
    .join('\n')}`;
}
