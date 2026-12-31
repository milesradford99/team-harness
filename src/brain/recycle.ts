// Regular cleanup: conversations of old main chat sessions are kept for 30 days (D-69); working directories of threads
// without activity for 30 days and with everything pushed are recycled (D-75); local projects are deleted for good 30
// days after being deleted in the admin console (D-87).
// For direct-mode bots only working directories set up by the platform are recycled; with direct.dir set, and for older
// threads that were not told about this, the user looks after them (D-86).
import type { Projects } from '../config/index.ts';
import { dropKept, emptyTrash, hasUnsaved, retire, type Snapshots } from '../executor/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { SessionManager } from '../session/index.ts';
import { logTo } from './log.ts';

const DAY_MS = 24 * 3600_000;
const IDLE_MS = 30 * DAY_MS;
/** How long old main chat records are kept. */
const PAST_MS = 30 * DAY_MS;
const EVERY_MS = 6 * 3600_000;

export interface RecyclingOptions {
  dataDir: string;
  sessions: SessionManager;
  snapshots: Snapshots;
  projects: Projects;
  /** Whether this thread's working directory may be recycled; bot: whose it is. */
  may: (sessionKey: string, bot: string | undefined) => boolean;
}

/** Runs once at startup and then every 6 hours. Returns how to stop. */
export function keepRecycling({ dataDir, sessions, snapshots, projects, may }: RecyclingOptions): () => void {
  const log = logTo(tr`Cleanup`);
  const run = async () => {
    const past = new Date(Date.now() - PAST_MS);
    await dropKept(dataDir, past).catch((e: Error) => log(tr`Cannot delete old main chat records: ${e.message}`));
    const gone = projects.purge();
    if (gone.length) log(tr`Deleted for good the projects that were deleted 30 days ago: ${gone.join(tr`, `)}`, 'info');
    const before = new Date(Date.now() - IDLE_MS);
    const count = await sessions.recycle(
      before,
      (key) => hasUnsaved(dataDir, key),
      (key, bot) => may(key, bot) && retire(dataDir, key, before),
    );
    if (count)
      log(
        tr`Recycled ${count} ${plural(count, 'thread')} not used for more than 30 days; the conversations are kept.`,
        'info',
      );
    await emptyTrash(dataDir);
    if (count) await snapshots.tidy();
  };
  const safely = () => void run().catch((e: Error) => log(tr`Cleanup failed: ${e.message}`));
  safely();
  const timer = setInterval(safely, EVERY_MS);
  return () => clearInterval(timer);
}
