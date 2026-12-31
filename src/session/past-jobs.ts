// Background tasks for the admin console (D-102): the list, and stopping or changing the end time when an admin clicks.
// The console is another process and must be able to stop them while the service is not running,
// so the registration and the process are handled here, and the service updates the card afterwards (catchUp in
// background.ts).
import type { BackgroundJobs } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { PastJob, WaitStore } from './wait-store.ts';

/** How many days finished ones are listed: as long as the logs are kept (background.ts in executor). */
const LISTED_MS = 7 * 24 * 3600_000;

export const pastJobs = (waits: WaitStore): PastJob[] => waits.jobs(Date.now() - LISTED_MS);

/**
 * Changes the end time without interrupting it; returns false if it has already ended. The process first, then the
 * registration: if it fails, the registration is unchanged.
 */
export async function limitJob(waits: WaitStore, jobs: BackgroundJobs, { id, job }: PastJob, until: number) {
  if (!waits.live(id)) return false;
  await jobs.limit(job.key, until);
  return waits.limit(id, until);
}

/** Returns false if it has already ended. Throws if it cannot be stopped; it can be tried again. */
export async function stopJob(waits: WaitStore, jobs: BackgroundJobs, { id, kind, job }: PastJob): Promise<boolean> {
  // Unregister first, then stop: the other way round, the service would take it for having exited by itself and wake
  // the task or start it again.
  const said = tr`An admin stopped the background ${kind === 'run' ? tr`command` : tr`service`} "${job.name}".`;
  const live = waits.end(id, 'cancelled', said);
  await jobs.stop(job.key);
  return live;
}
