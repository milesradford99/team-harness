// A Harness repository kept on this machine (D-87), for teams without code hosting. It is a local project with a fixed
// name, which agents clone and push as usual;
// it has no owner, so pushes need an admin's approval. The memory branch has the notes of every group, and the git
// service does not show it to agents (project-host.ts).
import type { Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Git } from './git.ts';
import { commit, createHarnessRepo, type HarnessOptions, harnessGit, remoteOf, resolveRef } from './harness.ts';
import { HARNESS, LOCAL_HARNESS, Projects } from './projects.ts';
import { harnessIsEmpty, seedHarness } from './template.ts';

const MAIN = 'refs/heads/main';
const RULES_FILE = 'AGENTS.md';

export const localHarness = (dataDir: string): HarnessOptions => ({
  dataDir,
  url: LOCAL_HARNESS,
  token: () => undefined,
});

/**
 * Switches to the one kept on this machine. from: the remote repository in use now; if there is none here yet, or it
 * was moved to a remote earlier, its rules and notes are copied over.
 * One that already exists here is used as it is and not overwritten.
 */
export async function useLocalHarness(
  dataDir: string,
  by: Identity,
  from?: HarnessOptions,
): Promise<'new' | 'kept' | 'copied'> {
  const projects = new Projects(dataDir);
  const had = projects.get(HARNESS);
  await projects.openHarness(by);
  const o = localHarness(dataDir);
  if (had && !had.moved && !(await harnessIsEmpty(o))) return 'kept';
  if (from && (await copy(from, remoteOf(o)))) return 'copied';
  if (!(await harnessIsEmpty(o))) return 'kept';
  await seedHarness(o, by);
  return 'new';
}

/**
 * If the remote cannot be reached, uses the service's last copy: that the remote no longer works is often the very
 * reason for switching.
 */
async function copy(from: HarnessOptions, to: string): Promise<boolean> {
  await createHarnessRepo(from).refresh();
  const git = harnessGit(from);
  const refs = [
    ['refs/th/rules', MAIN],
    ['refs/th/heads/memory', 'refs/heads/memory'],
  ] as const;
  const found: string[] = [];
  for (const [mine, theirs] of refs) if (await resolveRef(git, mine)) found.push(`+${mine}:${theirs}`);
  if (!found.some((r) => r.endsWith(MAIN))) return false;
  await git.run(['push', '-q', to, ...found]);
  return true;
}

export interface TeamRules {
  text: string;
  /** Which commit was read, used when saving to notice that someone else just changed it. */
  at: string;
}

const gitOf = (dataDir: string) =>
  new Git({ ...localHarness(dataDir), dir: remoteOf(localHarness(dataDir)), header: () => undefined });

/** The team rules on the main branch. */
export async function readRules(dataDir: string): Promise<TeamRules> {
  const git = gitOf(dataDir);
  const at = await git.text(['rev-parse', MAIN]);
  const has = await git.text(['ls-tree', '--name-only', at, '--', RULES_FILE]);
  return { at, text: has ? (await git.run(['cat-file', 'blob', `${at}:${RULES_FILE}`])).toString('utf8') : '' };
}

/** Saves the team rules. Returns false without overwriting if there was another commit since reading. */
export async function saveRules(dataDir: string, { text, at }: TeamRules, by: Identity): Promise<boolean> {
  const git = gitOf(dataDir);
  if ((await resolveRef(git, MAIN)) !== at) return false;
  const next = await commit(git, at, [{ path: RULES_FILE, content: text }], tr`Update team rules`, by);
  // Only switches if the main branch is still at at.
  return git.run(['update-ref', MAIN, next, at]).then(
    () => true,
    () => false,
  );
}
