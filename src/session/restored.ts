// After restoring from a backup, before the service starts (D-120): unfinished tasks are stopped, as they may have been
// finished after the backup; working directories and note directories are not in the backup and are prepared again in
// the next turn.
import type { DatabaseSync } from 'node:sqlite';
import { tr } from '../lang/index.ts';
import { ReplyStore } from './reply-store.ts';
import { end } from './reply-view.ts';
import { ScheduleStore } from './schedule-store.ts';
import { atomic } from './schema.ts';
import { SessionStore } from './store.ts';
import { WaitStore } from './wait-store.ts';

const SAID = tr`The service was restored from a backup and the task was interrupted`;

/** Returns how many tasks were stopped. */
export function settleRestored(db: DatabaseSync): number {
  const [turns, replies] = [new SessionStore(db), new ReplyStore(db)];
  const [waits, schedules] = [new WaitStore(db), new ScheduleStore(db)];
  return atomic(db, () => {
    const undone = [...turns.withStatus('running'), ...turns.withStatus('pending')];
    for (const { id, replyId } of undone) {
      turns.setStatus(id, 'interrupted', SAID);
      const { view, ref } = replies.load(replyId);
      end(view, { how: 'failed', said: SAID }, 0);
      // Only the records change, not the cards in the chat: those may show results from after the backup.
      replies.save(replyId, { view, ref }, true);
      const run = schedules.runOf(replyId);
      if (run) schedules.setRun(run.id, { state: 'stopped', note: SAID, endedAt: Date.now() });
    }
    // Those that would continue by themselves at some time, and background tasks that no longer exist. Followed pull
    // requests stay.
    for (const w of waits.waiting()) if (w.job || w.kind === 'time') waits.end(w.id, 'dropped', SAID);
    db.prepare('UPDATE topics SET repos_json = NULL, recycled_at = ?').run(new Date().toISOString());
    // The note directory is placed again. If the old list were kept, missing files would look as if the agent had
    // deleted them.
    db.exec('DROP TABLE IF EXISTS topic_memory');
    return undone.length;
  });
}
