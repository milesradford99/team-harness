// What restarting the machine would interrupt (D-122). Web services in the background start again by themselves.
import type { DatabaseSync } from 'node:sqlite';

/** Turns set aside until later do not count, and neither do those waiting for a person. */
export const busy = (db: DatabaseSync): boolean =>
  db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM turns WHERE status = 'running' OR (status = 'pending' AND not_before IS NULL))
         OR EXISTS (SELECT 1 FROM waits WHERE status = 'waiting' AND kind = 'run') AS busy`,
    )
    .get()?.busy === 1;
