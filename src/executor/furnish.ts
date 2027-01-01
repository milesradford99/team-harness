// Furnishes the working directory: the team documents in the Harness repository for a new thread (D-75), and the
// repositories for sessions with read-only tools (D-69). Whatever cannot be placed does not affect the turn.

import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRepo } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { docsText } from './harness-submit.ts';
import { refreshRepos } from './place-repos.ts';
import type { SessionPaths } from './session-dir.ts';

export interface HarnessDocs {
  /** Writes docs/ of the repository into this directory; writes nothing if there is none. */
  docs: (into: string) => Promise<void>;
}

/** Temporary sessions for comparison get them too, so that conditions match the original thread. */
export async function furnish(p: SessionPaths, harness?: HarnessDocs): Promise<void> {
  await harness
    ?.docs(join(p.ws, 'docs'))
    .catch((e: Error) => appendFileSync(p.runnerLog, `${tr`Cannot prepare the team documents: ${e.message}`}\n`));
}

/** For sessions with read-only tools, updates the repositories at the start of every turn (D-69). */
export async function refurnish(p: SessionPaths, repos: SessionRepo[] = []): Promise<void> {
  const missing = await refreshRepos(p.ws, join(p.root, 'placed.json'), repos);
  if (missing.length)
    appendFileSync(p.runnerLog, tr`These repositories could not be updated: ${missing.join(tr`, `)}\n`);
}

/**
 * Text appended to the system prompt. Empty if there are no documents, or if docs is a business repository.
 */
export function docsGuide(ws: string, cwd: string, url: string, repos: SessionRepo[] = []): string {
  const docs = join(ws, 'docs');
  if (!existsSync(docs) || repos.some((r) => r.dir === 'docs')) return '';
  return docsText(cwd === ws ? 'docs' : docs, url);
}
