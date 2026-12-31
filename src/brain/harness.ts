// Connects the Harness repository (D-58): the copy for rules and notes, following new templates, taking notes, and
// drafts waiting for an admin to confirm.
import { createHarnessRepo, syncTemplate } from '../config/index.ts';
import type { NoteBook } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { createNoteBook } from '../memory/index.ts';
import { Drafts } from './drafts.ts';
import type { Alarm } from './line.ts';
import { logTo } from './log.ts';
import { harnessToken, type State } from './state.ts';
import { keepTemplate } from './template.ts';
import { ToolDrafts } from './tool-drafts.ts';

export type Harness = Awaited<ReturnType<typeof openHarness>>;

/**
 * It is fetched every 5 minutes (watch.ts). If one fetch fails right after another worked, nothing is out of date, so
 * threads only mention it after a few have failed in a row.
 */
const RECENT_MS = 15 * 60_000;

/**
 * If it cannot be reached but there is a local copy, that is used for now; without any copy it throws, so nobody thinks
 * the rules are in effect.
 */
export async function openHarness(state: State, url: string, onRefresh: () => void) {
  const { dataDir, db, secrets } = state;
  const token = harnessToken(state, url);
  const fetched = createHarnessRepo({ dataDir, url, token });
  let syncedAt = 0;
  const repo = {
    ...fetched,
    async refresh() {
      const problem = await fetched.refresh();
      if (!problem) syncedAt = Date.now();
      return problem;
    },
  };
  const problem = await repo.refresh();
  if (problem) {
    const { agentsMd, skills } = await repo.rules();
    // Not a configuration error: it also happens when the network is not ready after booting, and systemd starts it
    // again a little later.
    if (!agentsMd && !skills.length) throw new Error(tr`Cannot connect to the Harness repository ${url}: ${problem}`);
    console.error(
      tr`Cannot connect to the Harness repository ${url}: ${problem}\nUsing the rules and notes from the last sync.`,
    );
  }
  const refresh = () => repo.refresh().finally(onRefresh);
  let stop = () => {};
  const follow = (tell: (a: Alarm) => void) => {
    const sync = () => syncTemplate({ dataDir, url, token });
    stop = keepTemplate({ sync, landed: refresh, tell, log: logTo(tr`Templates`) });
  };
  const book: NoteBook = createNoteBook({
    ...{ db, repo: { ...repo, refresh } },
    recent: () => Date.now() - syncedAt < RECENT_MS,
  });
  return {
    ...{ repo, book, drafts: new Drafts(db, secrets), tools: new ToolDrafts(db, secrets) },
    /** Starts following new templates, until stop. */
    follow,
    stop: () => stop(),
  };
}
