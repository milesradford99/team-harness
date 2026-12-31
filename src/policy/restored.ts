// After restoring from a backup, one-time approvals that were granted but not used are void (INV-08): they may have
// been used after the backup was made. Long-term permissions stay as they are in the backup.
import type { DatabaseSync } from 'node:sqlite';
import { Tickets } from './tickets.ts';

export function dropTemporary(db: DatabaseSync) {
  new Tickets(db, Date.now);
  db.exec(`UPDATE tickets SET status = 'expired' WHERE status = 'approved'`);
}
