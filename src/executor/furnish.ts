// Furnishes the working directory of a new thread: the repositories this group can read (D-60) and the team documents
// in the Harness repository (D-75). Whatever cannot be placed does not affect the turn.

import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRepo } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { docsText } from './harness-submit.ts';
import { placeRepos, refreshRepos } from './place-repos.ts';
import type { SessionPaths } from './session-dir.ts';

export interface HarnessDocs {
  /** Writes docs/ of the repository into this directory; writes nothing if there is none. */
  docs: (into: string) => Promise<void>;
}

/** Temporary sessions for comparison get them too, so that conditions match the original thread. */
export async function furnish(p: SessionPaths, repos: SessionRepo[] = [], harness?: HarnessDocs): Promise<void> {
  const log = (line: string) => appendFileSync(p.runnerLog, `${line}\n`);
  const missing = await placeRepos(p.ws, repos);
  if (missing.length)
    log(tr`These repositories could not be prepared in advance and will be fetched when used: ${missing.join(tr`, `)}`);
  await harness?.docs(join(p.ws, 'docs')).catch((e: Error) => log(tr`Cannot prepare the team documents: ${e.message}`));
}

/** For sessions with read-only tools, updates the repositories at the start of every turn (D-69). */
export async function refurnish(p: SessionPaths, repos: SessionRepo[] = []): Promise<void> {
  const missing = await refreshRepos(p.ws, join(p.root, 'placed.json'), repos);
  if (missing.length)
    appendFileSync(p.runnerLog, tr`These repositories could not be updated: ${missing.join(tr`, `)}\n`);
}

/**
 * Text appended to the system prompt. Empty if there are no documents, or if docs is a business repository placed in
 * advance.
 */
export function docsGuide(ws: string, cwd: string, url: string, repos: SessionRepo[] = []): string {
  const docs = join(ws, 'docs');
  if (!existsSync(docs) || repos.some((r) => r.dir === 'docs')) return '';
  return docsText(cwd === ws ? 'docs' : docs, url);
}
