// Puts the template (skeleton.ts) into the Harness repository: empty ones get a copy, and earlier ones have the new
// template merged in after an update (D-83).
//
// Every version of the template is a commit in the repository's history, so there is no need to record separately which
// version a repository has:
// main   T1 ── commits of the team ── M      M merges T2 into main, and next time T2 is what to compare with
// └────── T2 ────────────────┘
// Compares three versions of each file: the previous template, the repository now, and the new template. Files the team
// never touched are replaced; in those they did, only what the template changed is merged,
// and if that fails the team's version stays and is never overwritten. In repositories that did not start from the
// template, not a word changes.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Git } from './git.ts';
import { BRAIN_EMAIL, commit, type HarnessOptions, harnessGit, remoteOf, resolveRef } from './harness.ts';
import { type Template, templateFor } from './skeleton.ts';

/**
 * The team rules (D-09: rules go through pull requests): once the team wrote them they are left alone, even if merging
 * would work.
 */
const RULES_FILE = 'AGENTS.md';
const HEAD = 'refs/th/template/head';
/**
 * The template commit this machine last dealt with: pushed as a branch and not merged yet, or not merged because of
 * conflicts; this avoids saying so again at every start.
 */
const HANDLED = 'refs/th/template/handled';
const BRANCH = 'team-harness/template-';
const TRIES = 3;
const SELF: Identity = { channel: 'cli', id: 'team-harness', name: 'Team Harness' };

/** Whether the repository has anything in it. Throws if it cannot be reached. */
export async function harnessIsEmpty(o: HarnessOptions): Promise<boolean> {
  return !(await harnessGit(o).text(['ls-remote', remoteOf(o)]));
}

export async function seedHarness(o: HarnessOptions, by: Identity, { version, files }: Template = templateFor(o.url)) {
  const git = harnessGit(o);
  const changes = Object.entries(files).map(([path, content]) => ({ path, content }));
  const oid = await commit(git, undefined, changes, titled(tr`Initialize the Harness repository`, version), by);
  await git.run(['push', '-q', remoteOf(o), `${oid}:refs/heads/main`]);
}

export interface TemplateSync {
  /** The updated files. */
  changed: string[];
  /** Files that conflict with the team's changes, where the team's version was kept. */
  kept: string[];
  /** If the main branch does not accept direct pushes, the update is on this branch, waiting to be merged. */
  branch?: string;
}

/**
 * Brings the repository up to date with template. Returns undefined if there is nothing to do or this version was
 * already dealt with; throws if it cannot be reached or pushed to.
 */
export async function syncTemplate(
  o: HarnessOptions,
  template: Template = templateFor(o.url),
): Promise<TemplateSync | undefined> {
  const git = harnessGit(o);
  const remote = remoteOf(o);
  for (let i = 1; ; i++) {
    await git.run(['fetch', '-q', '--no-tags', '--no-write-fetch-head', remote, `+HEAD:${HEAD}`]);
    const head = await git.text(['rev-parse', HEAD]);
    const plan = await planOf(git, head, template);
    if (!plan) return undefined;
    const { changed, kept, next, handled } = plan;
    const done = async (r: TemplateSync | undefined) => {
      await git.run(['update-ref', HANDLED, handled]);
      return r;
    };
    if (!next) return done(kept.length ? { changed, kept } : undefined);
    const main = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(
      await git.text(['ls-remote', '--symref', remote, 'HEAD']),
    )?.[1];
    if (!main) throw new Error(tr`Cannot determine the default branch`);
    try {
      await git.run(['push', '-q', remote, `${next}:refs/heads/${main}`]);
      return done({ changed, kept });
    } catch (e) {
      // Only a clear refusal by the platform counts as not accepted; for things like a lost connection, try again next
      // time.
      if (!/\[(remote )?rejected\]/.test((e as Error).message)) throw e;
    }
    // The main branch just got a new commit: start over on top of it.
    const now = (await git.text(['ls-remote', remote, 'HEAD'])).split('\t')[0];
    if (now !== head && i < TRIES) continue;
    const branch = `${BRANCH}${template.version}`;
    // Another machine already pushed this version, or someone went on working on it: leave it alone.
    if (await git.text(['ls-remote', remote, `refs/heads/${branch}`])) return done(undefined);
    await git.run(['push', '-q', remote, `${next}:refs/heads/${branch}`]);
    return done({ changed, kept, branch });
  }
}

const titled = (title: string, version: number) => `${title}\n\nTemplate-Version: ${version}\n`;

/** Repositories initialized early have no version and count as version 0. */
async function versionOf(git: Git, oid: string): Promise<number> {
  const message = await git.text(['log', '-1', '--format=%B', oid]);
  return Number(/^Template-Version: (\d+)$/m.exec(message)?.[1] ?? 0);
}

/**
 * The latest template commit in the history of the main branch. Commits on the memory branch are also made by the
 * service, so the title matters too.
 */
async function lastTemplate(git: Git, head: string): Promise<string | undefined> {
  const titles = ['^Template-Version: ', '^初始化 Harness 仓库$', '^团队的 .* 仓库骨架$'];
  const args = ['--no-merges', `--committer=<${BRAIN_EMAIL}>`, ...titles.map((t) => `--grep=${t}`)];
  return (await git.text(['log', '-1', '--format=%H', ...args, head])) || undefined;
}

interface Plan {
  changed: string[];
  kept: string[];
  /** The commit to push; missing if nothing changes. */
  next: string | undefined;
  handled: string;
}

async function planOf(git: Git, head: string, { version, files }: Template): Promise<Plan | undefined> {
  const last = await lastTemplate(git, head);
  // Older than what is in the repository: after a rollback, or because another machine updated earlier. Do not change
  // things back.
  if (!last || (await versionOf(git, last)) >= version) return undefined;
  const before = await handledSince(git, last);
  if (before && (await versionOf(git, before)) >= version) return undefined;

  const paths = new Set(Object.keys(files));
  for (const t of before ? [last, before] : [last]) {
    for (const p of (await git.text(['ls-tree', '-r', '-z', '--name-only', t])).split('\0')) if (p) paths.add(p);
  }
  const kept: string[] = [];
  const changes: Change[] = [];
  for (const path of paths) {
    const mine = await fileAt(git, head, path);
    const r = await decide(git, path, await baseOf(git, { path, head, mine, last, before }), mine, files[path]);
    if (r === 'conflict') kept.push(path);
    else if (r) changes.push({ path, content: r.content, executable: mine?.executable });
  }

  const from = before ?? last;
  const pure = [...paths].map((path) => ({ path, content: files[path] }));
  const title = titled(tr`Update the Harness repository template`, version);
  const handled = await commit(git, from, pure, title, SELF);
  const changed = changes.map((c) => c.path);
  if (!changed.length) return { changed, kept, next: undefined, handled };
  // Nobody touched it since it was initialized: append directly, keeping the history a straight line.
  if (head === from) return { changed, kept, next: handled, handled };
  return {
    changed,
    kept,
    next: await commit(git, head, changes, tr`Merge the new version of the Harness repository template`, SELF, handled),
    handled,
  };
}

/**
 * What this machine last dealt with only counts if it follows last: the data directory may have been used with another
 * repository.
 */
async function handledSince(git: Git, last: string): Promise<string | undefined> {
  const oid = await resolveRef(git, HANDLED);
  if (!oid || oid === last) return undefined;
  const after = git.run(['merge-base', '--is-ancestor', last, oid]);
  return after.then(
    () => oid,
    () => undefined,
  );
}

interface Entry {
  oid: string;
  /** Links, directories and other things that are not ordinary files have no content. */
  content: string | undefined;
  executable: boolean;
}
type Change = Parameters<typeof commit>[2][number];

async function fileAt(git: Git, ref: string, path: string): Promise<Entry | undefined> {
  // If the team replaced a parent directory with a file or link, the place counts as taken too.
  const top = path.split('/')[0] as string;
  for (const p of new Set([path, top])) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(await git.text(['ls-tree', '-z', ref, '--', p]));
    if (!m || (p !== path && m[2] === 'tree')) continue;
    const oid = m[3] as string;
    const plain = p === path && m[1]?.startsWith('100');
    const content = plain ? (await git.run(['cat-file', 'blob', oid])).toString('utf8') : undefined;
    return { oid, content, executable: m[1] === '100755' };
  }
  return undefined;
}

interface Place {
  path: string;
  head: string;
  mine: Entry | undefined;
  last: string;
  before: string | undefined;
}

/**
 * Which version of the template to compare this file with. If the version pushed as a branch was squashed when merging,
 * that commit is not in the history, so look for its content:
 * if it appeared unchanged, or merging it again changes nothing, it was merged.
 */
async function baseOf(git: Git, { path, head, mine, last, before }: Place): Promise<Entry | undefined> {
  const base = await fileAt(git, last, path);
  const offered = before && (await fileAt(git, before, path));
  if (!offered) return base;
  if (await git.text(['log', '-1', '--format=%H', `--find-object=${offered.oid}`, head, '--', path])) return offered;
  if (base?.content === undefined || mine?.content === undefined || offered.content === undefined) return base;
  return (await threeWay(git, base.content, mine.content, offered.content)) === mine.content ? offered : base;
}

/** What this file should become; undefined means leave it alone. */
async function decide(
  git: Git,
  path: string,
  base: Entry | undefined,
  mine: Entry | undefined,
  next: string | undefined,
): Promise<{ content: string | undefined } | 'conflict' | undefined> {
  // Files new in the template are added; those the team deleted are not brought back.
  if (!mine) return base || next === undefined ? undefined : { content: next };
  // Left alone: files the team wrote that the template lacked, files replaced with links, and files emptied to disable
  // them.
  if (!base || !mine.content?.trim() || mine.content === next) return undefined;
  if (mine.content === base.content) return { content: next };
  if (next === undefined || next === base.content || path === RULES_FILE) return undefined;
  const content = await threeWay(git, base.content ?? '', mine.content, next);
  return content === undefined ? 'conflict' : { content };
}

/** Merges the changes from base to next into mine; returns undefined if that fails. */
async function threeWay(git: Git, base: string, mine: string, next: string): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), 'th-template-'));
  try {
    const files = Object.entries({ mine, base, next }).map(([name, content]) => {
      writeFileSync(join(dir, name), content);
      return join(dir, name);
    });
    return (await git.run(['merge-file', '-q', '-p', ...files])).toString('utf8');
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
