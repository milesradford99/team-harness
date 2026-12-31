// The Harness repository (D-52, D-58): AGENTS.md and skills/ on the default branch are the team rules, the memory
// branch has the notes.
// access/ has drafts of connection settings, which are only shown to admins and take effect when they click (D-57).
// Permissions, Claude Code settings and hooks in the repository are never read: agents can push code to repositories,
// so reading them would let agents grant themselves permissions (INV-12).
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HarnessRepo, HarnessRules, Identity, TextFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { DEFAULT_SETUP, SETUP_FILE } from './default-setup.ts';
import { Git } from './git.ts';
import { HARNESS, LOCAL, LOCAL_HARNESS } from './projects.ts';

export interface HarnessOptions {
  /** The service's data directory: the bare repository is <dataDir>/harness.git. */
  dataDir: string;
  url: string;
  /** The token for the repository, fetched every time; undefined means no authorization. */
  token: () => string | undefined | Promise<string | undefined>;
}

const RULES = 'refs/th/rules';
const MEMORY = 'refs/th/heads/memory';
const ZERO = '0'.repeat(40);
/**
 * Size limits for single files and all files together, so that one large file does not slow down the start of every
 * session.
 */
const MAX_FILE = 256 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
/** docs/ is material for people and may have images and PDFs, so the limits are wider. */
const MAX_DOC = 20 * 1024 * 1024;
const MAX_DOCS = 100 * 1024 * 1024;
/** The program of a tool may be a single bundled file. */
const MAX_TOOL = 2 * 1024 * 1024;
const PUSH_TRIES = 3;

export interface ToolFiles {
  name: string;
  files: TextFile[];
  problem?: string;
}

/**
 * The address the service itself uses to fetch and push: for a repository kept on this machine, that directory (D-87).
 */
export const remoteOf = ({ dataDir, url }: HarnessOptions) =>
  url === LOCAL_HARNESS ? join(dataDir, LOCAL, `${HARNESS}.git`) : url;

/** The service's own bare repository. */
export const harnessGit = ({ dataDir, url, token }: HarnessOptions) =>
  new Git({
    dir: join(dataDir, 'harness.git'),
    dataDir,
    url,
    header: async () => {
      const t = url === LOCAL_HARNESS ? undefined : await token();
      return t ? ['Authorization', `Basic ${Buffer.from(`x-access-token:${t}`).toString('base64')}`] : undefined;
    },
  });

export function createHarnessRepo(o: HarnessOptions): HarnessRepo & {
  /** Drafts of connection settings: access/<name>.json on the default branch. */
  drafts(): Promise<TextFile[]>;
  /**
   * tools/ on the default branch: each subdirectory is a server-side tool, with path starting at the tool's own
   * directory. What cannot be taken in is explained in problem (D-79).
   */
  tools(): Promise<ToolFiles[]>;
  /**
   * env/setup.sh on the default branch: the setup script of the team's shared environment, or the default one if there
   * is no such file (D-75). undefined if the repository was never fetched.
   */
  setup(): Promise<string | undefined>;
  /**
   * Writes docs/ of the default branch into into (D-75). into does not exist yet, so nothing of anyone else is in it;
   * it is not created if the repository has no docs/.
   */
  docs(into: string): Promise<void>;
} {
  const git = harnessGit(o);
  const remote = remoteOf(o);
  // git operations run one at a time, so that temporary indexes and refs do not interfere.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const next = queue.then(f, f);
    queue = next.catch(() => {});
    return next;
  };

  const fetch = async () => {
    // memory is written as a wildcard: it is not an error if the remote does not have the branch yet. --prune: a branch
    // deleted on the remote does not stay here.
    const refs = [`+HEAD:${RULES}`, '+refs/heads/memory*:refs/th/heads/memory*'];
    await git.run(['fetch', '-q', '--no-tags', '--prune', '--no-write-fetch-head', remote, ...refs]);
  };

  return {
    url: o.url,
    refresh: () =>
      serial(async () => {
        try {
          await fetch();
          return undefined;
        } catch (e) {
          return (e as Error).message.split('\n').at(-1);
        }
      }),
    rules: () =>
      serial(async (): Promise<HarnessRules> => {
        const all = await filesAt(git, RULES, ['AGENTS.md', 'skills/']);
        return {
          agentsMd: all.find((f) => f.path === 'AGENTS.md')?.content ?? '',
          skills: all
            .filter((f) => f.path.startsWith('skills/'))
            .map((f) => ({ ...f, path: f.path.slice('skills/'.length) })),
        };
      }),
    drafts: () => serial(() => filesAt(git, RULES, ['access/'])),
    tools: () => serial(() => toolsAt(git, RULES)),
    setup: () =>
      serial(async () => {
        if (!(await resolveRef(git, RULES))) return undefined;
        const [file] = await filesAt(git, RULES, [SETUP_FILE]);
        return file ? file.content : DEFAULT_SETUP;
      }),
    docs: (into) =>
      serial(async () => {
        for (const { path, data } of await blobsAt(git, RULES, ['docs/'], MAX_DOC, MAX_DOCS)) {
          const file = join(into, path.slice('docs/'.length));
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, data, { flag: 'wx' });
        }
      }),
    notes: () => serial(() => filesAt(git, MEMORY, ['global/', 'groups/', 'people/'])),
    commitNotes: (changes, message, by) =>
      serial(async () => {
        for (let i = 1; ; i++) {
          // Always appended to the latest commit on the remote: if someone changed something on the platform, this
          // builds on it.
          await fetch();
          const parent = await resolveRef(git, MEMORY);
          const oid = await commit(git, parent, changes, message, by);
          try {
            await git.run(['push', '-q', remote, `${oid}:refs/heads/memory`]);
            await git.run(['update-ref', MEMORY, oid]);
            return;
          } catch (e) {
            if (i >= PUSH_TRIES) throw e;
          }
        }
      }),
  };
}

export const resolveRef = (git: Git, ref: string) =>
  git.text(['rev-parse', '--verify', '-q', ref]).catch(() => undefined);

/** Text files under a prefix at a ref. Binary files are neither rules nor notes. */
async function filesAt(git: Git, ref: string, prefixes: string[]): Promise<TextFile[]> {
  return (await blobsAt(git, ref, prefixes, MAX_FILE, MAX_TOTAL))
    .filter((f) => !f.data.includes(0))
    .map(({ path, data, executable }) => ({
      path,
      content: data.toString('utf8'),
      ...(executable ? { executable } : {}),
    }));
}

/**
 * A tool with a file missing is not what the admin saw, so files that cannot be taken in must be reported, not skipped
 * silently.
 */
async function toolsAt(git: Git, ref: string): Promise<ToolFiles[]> {
  const skipped: string[] = [];
  const all = await blobsAt(git, ref, ['tools/'], MAX_TOOL, MAX_TOTAL, (path) => skipped.push(path));
  const tools = new Map<string, ToolFiles>();
  const at = (path: string) => {
    const [, name, rest] = /^tools\/([^/]+)\/(.+)$/s.exec(path) ?? [];
    if (!name || !rest) return undefined;
    const t = tools.get(name) ?? { name, files: [] };
    tools.set(name, t);
    return { t, path: rest };
  };
  for (const { path, data, executable } of all) {
    const to = at(path);
    if (data.includes(0)) skipped.push(path);
    else to?.t.files.push({ path: to.path, content: data.toString('utf8'), ...(executable ? { executable } : {}) });
  }
  for (const path of skipped) {
    const to = at(path);
    if (to)
      to.t.problem ??= tr`${to.path} cannot be used: only text files of up to ${MAX_TOOL / 1024 / 1024} MB each are supported, and no links`;
  }
  return [...tools.values()];
}

/** Ordinary files under a prefix, skipping those that are too large and telling skip which ones. */
async function blobsAt(
  git: Git,
  ref: string,
  prefixes: string[],
  maxFile: number,
  maxTotal: number,
  skip: (path: string) => void = () => {},
): Promise<{ path: string; data: Buffer; executable: boolean }[]> {
  if (!(await resolveRef(git, ref))) return [];
  const list = (await git.run(['ls-tree', '-r', '-z', '--long', ref, '--', ...prefixes])).toString('utf8');
  const picked: { oid: string; path: string; executable: boolean }[] = [];
  let total = 0;
  for (const line of list.split('\0')) {
    // Only ordinary files: links (120000) and submodules (160000) are left out.
    const m = /^(100644|100755) blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(line);
    const size = Number(m?.[3]);
    if (!m || size > maxFile || total + size > maxTotal) {
      if (line) skip(line.slice(line.indexOf('\t') + 1));
      continue;
    }
    total += size;
    picked.push({ oid: m[2] as string, path: m[4] as string, executable: m[1] === '100755' });
  }
  if (!picked.length) return [];
  const blobs = splitBatch(await git.run(['cat-file', '--batch'], { input: picked.map((f) => `${f.oid}\n`).join('') }));
  return picked.map(({ path, executable }, i) => ({ path, executable, data: blobs[i] ?? Buffer.alloc(0) }));
}

/** The email the service commits with, by which commits of the template are recognized (template.ts). */
export const BRAIN_EMAIL = 'brain@team-harness.invalid';

/**
 * Makes a commit on top of parent and returns its id without touching any ref. merged: another commit merged at the
 * same time; the content is still parent plus changes.
 */
export async function commit(
  git: Git,
  parent: string | undefined,
  changes: { path: string; content: string | undefined; executable?: boolean }[],
  message: string,
  by: Identity,
  merged?: string,
) {
  const index = join(git.dir, `th-index-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  rmSync(index, { force: true });
  try {
    await git.run(parent ? ['read-tree', parent] : ['read-tree', '--empty'], { env });
    let info = '';
    for (const c of changes) {
      if (c.content === undefined) info += `0 ${ZERO}\t${c.path}\0`;
      else
        info += `${c.executable ? '100755' : '100644'} ${await git.text(['hash-object', '-w', '--stdin'], { input: c.content })}\t${c.path}\0`;
    }
    await git.run(['update-index', '-z', '--index-info'], { env, input: info });
    const tree = await git.text(['write-tree'], { env });
    const parents = [parent, merged].flatMap((p) => (p ? ['-p', p] : []));
    return await git.text(['commit-tree', tree, ...parents], { input: message, env: who(by) });
  } finally {
    rmSync(index, { force: true });
  }
}

/** The author is whoever taught it, the committer is the service. */
function who(by: Identity): Record<string, string> {
  const name = by.name.replace(/[<>\n]/g, '').trim() || by.id;
  const local = by.id.replace(/[^\w.+-]/g, '_');
  return {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: `${local}@${by.channel}.team-harness.invalid`,
    GIT_COMMITTER_NAME: 'team-harness',
    GIT_COMMITTER_EMAIL: BRAIN_EMAIL,
  };
}

/**
 * The output of `git cat-file --batch`: a header line `<oid> <type> <size>` for each object, then the content and a
 * line break.
 */
function splitBatch(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let at = 0;
  while (at < buf.length) {
    const nl = buf.indexOf(10, at);
    const size = Number(buf.subarray(at, nl).toString('utf8').split(' ')[2]);
    out.push(buf.subarray(nl + 1, nl + 1 + size));
    at = nl + 1 + size + 1;
  }
  return out;
}
