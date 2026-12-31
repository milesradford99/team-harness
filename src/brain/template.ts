// After a system upgrade, brings Harness repositories created earlier up to the new template (D-83). Usually nobody is
// disturbed:
// admins only get a private message if the main branch is protected and someone has to merge, or if it conflicts with
// the team's changes, once per version.
import type { TemplateSync } from '../config/index.ts';
import { plural, tr } from '../lang/index.ts';
import type { Alarm } from './line.ts';

const RETRY_MS = 3600_000;

export interface TemplateOptions {
  sync: () => Promise<TemplateSync | undefined>;
  /** The main branch was updated; fetch it again. */
  landed: () => Promise<unknown>;
  tell: (a: Alarm) => void;
  log: (msg: string, level?: 'warn' | 'info') => void;
}

/** Runs once after startup, and again an hour later if it failed. Returns how to stop. */
export function keepTemplate({ sync, landed, tell, log }: TemplateOptions): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const go = async () => {
    try {
      const r = await sync();
      if (!r || stopped) return;
      if (r.changed.length)
        log(tr`Updated ${r.changed.join(tr`, `)}${r.branch ? tr`, on the branch ${r.branch}` : ''}`, 'info');
      const news = newsOf(r);
      if (news) tell(news);
      if (!r.branch) await landed();
    } catch (e) {
      log(tr`Cannot update the templates of the Harness repository, will retry later: ${(e as Error).message}`);
      if (!stopped) timer = setTimeout(go, RETRY_MS);
    }
  };
  void go();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function newsOf({ changed, kept, branch }: TemplateSync): Alarm | undefined {
  const clash = kept.length
    ? tr`${kept.join(tr`, `)} ${plural(kept.length, 'conflicts', 'conflict')} with the team's changes, so the team's version was kept. To get the new content, mention the bot in a thread and ask it to compare with the default template.`
    : '';
  if (branch) {
    const line = tr`Direct pushes to the main branch are not allowed, so the update was pushed to the branch ${branch}: ${changed.join(tr`, `)}. Create a PR on the code platform and merge it; all of the team's changes were kept. ${clash}`;
    return { bad: false, title: tr`An update of the Harness repository's templates is waiting to be merged`, line };
  }
  return clash
    ? { bad: false, title: tr`Part of an update of the Harness repository's templates was not merged`, line: clash }
    : undefined;
}
