import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TextFile, TurnRequest, Workspace } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { addressPolicy } from './address-guard.ts';
import type { SandboxSpec } from './ipc.ts';
import { ensureDir, NOTE_FOLDERS, writeFile } from './safe-fs.ts';
import { inHome, machineRules } from './toolchains.ts';

/** The team rules when no Harness repository is connected. */
const NO_RULES = '# Team rules\n\nNo Harness repository is configured, so there are no team rules.\n';

export interface SessionPaths {
  root: string;
  ws: string;
  home: string;
  tmp: string;
  config: string;
  /**
   * The notes directory, where Claude Code's auto memory points. The agent can write to it, and the service collects it
   * at the end of every turn (D-58).
   */
  notes: string;
  /** Attachments of the thread; written by the service, read-only for the agent (D-74). */
  inbox: string;
  /** Commands provided by the platform; written by the service, and the agent can only run them (th-command.ts). */
  bin: string;
  /** Files the agent wants to send to the thread; written by the agent, read by the service (outbox.ts). */
  outbox: string;
  /** Which files in out/ have been handled. */
  sent: string;
  /**
   * The runner's own working directory, always empty. On every start srt makes any .git/config and .git/hooks it finds
   * under the runner's current directory read-only. If the runner stood in the working directory, a repository's git
   * configuration could not be changed and the repository could not be deleted from the thread's second turn on.
   */
  run: string;
  runnerLog: string;
  runnerState: string;
  /**
   * Usage counted by the SDK itself at the end of each turn, for comparison with the model relay's records
   * (sdk-usage.ts).
   */
  sdkUsage: string;
  /** How long the conversation is and when it was last used (context-size.ts). */
  context: string;
  /** Length and hash of the transcript at the end of the last turn (transcript.ts). */
  transcriptSeal: string;
}

// Paths are kept as short as possible: srt puts the proxy's bridge socket into the runner's TMPDIR (the session's tmp).
// A Unix socket path has at most 108 bytes and the socket's file name takes 38. So session directories are
// <dataDir>/s/<sessionKey>/, and the data directory itself has at most MAX_DATA_DIR bytes.
export const MAX_DATA_DIR = 50;

export function sessionPaths(dataDir: string, sessionKey: string): SessionPaths {
  if (!/^[\w-]{1,16}$/.test(sessionKey)) throw new Error(tr`Invalid session ID: ${sessionKey}`);
  const root = join(dataDir, 's', sessionKey);
  return {
    root,
    ws: join(root, 'ws'),
    home: join(root, 'home'),
    tmp: join(root, 'tmp'),
    config: join(root, 'cfg'),
    notes: join(root, 'notes'),
    inbox: join(root, 'in'),
    bin: join(root, 'bin'),
    outbox: join(root, 'out'),
    sent: join(root, 'sent.json'),
    run: join(root, 'run'),
    runnerLog: join(root, 'runner.log'),
    runnerState: join(root, 'runner.json'),
    sdkUsage: join(root, 'sdk-usage.jsonl'),
    context: join(root, 'context.json'),
    transcriptSeal: join(root, 'transcript.json'),
  };
}

/**
 * What the service writes into the session directory and the agent can only read: rules and skills. They are mounted
 * read-only in the sandbox and can be neither changed nor replaced.
 */
const brainOwned = (p: SessionPaths) => [join(p.ws, 'CLAUDE.md'), join(p.ws, 'AGENTS.md'), join(p.ws, '.claude')];

/**
 * Prepares the session directory. The content is the same every turn, so it does not break Claude Code's cache. This
 * runs outside the sandbox and the agent may have changed things there in the last turn, so files are always written
 * through safe-fs, which does not follow links.
 */
export function prepare(p: SessionPaths, workspace?: Workspace, memory?: TurnRequest['memory']): { first: boolean } {
  const first = !existsSync(p.ws);
  for (const d of [p.ws, p.home, p.tmp, p.config, p.run, p.inbox, p.bin, p.outbox]) ensureDir(p.root, d);
  // Rules are only in AGENTS.md. Claude Code before 2.1.277 (direct mode uses the one installed on the machine) only
  // reads CLAUDE.md, so add one that imports it.
  writeFile(p.ws, 'CLAUDE.md', '@AGENTS.md\n');
  writeFile(p.ws, 'AGENTS.md', workspace?.agentsMd ?? NO_RULES);
  ensureDir(p.ws, join(p.ws, '.claude'));
  for (const f of workspace?.skills ?? []) writeFile(p.ws, join('.claude/skills', f.path), f.content, f.executable);
  if (workspace) prepareNotes(p, workspace.notes, memory);
  return { first };
}

/**
 * The notes directory: the global and group layers are placed only once, when the thread starts; the agent writes to
 * them afterwards, so they must not be overwritten. The index is rewritten every turn, and the personal layer is
 * replaced as a whole when the person changes.
 */
function prepareNotes(p: SessionPaths, notes: TextFile[], memory: TurnRequest['memory']) {
  const first = !existsSync(p.notes);
  ensureDir(p.root, p.notes);
  if (memory?.personal) rmSync(join(p.notes, 'personal'), { recursive: true, force: true });
  for (const d of NOTE_FOLDERS) ensureDir(p.notes, join(p.notes, d));
  for (const f of [...(first ? notes : []), ...(memory?.personal ?? [])]) writeFile(p.notes, f.path, f.content);
  if (memory) writeFile(p.notes, 'MEMORY.md', memory.index);
}

export function sandboxSpec(
  dataDir: string,
  p: SessionPaths,
  reachableHosts: string[],
  mirrors: string[],
  /** The command to start in the sandbox. */
  argv: string[],
  /**
   * With a shared snapshot, the programs brought into the sandbox from the machine (snapshot-view.ts); none of the
   * machine's other tools are. Without one, the sandbox sees the machine's system directories and nothing else.
   */
  programs?: string[],
): SandboxSpec {
  const home = programs ? { denyRead: [homedir()], allowRead: programs.filter(inHome) } : machineRules(argv);
  const mine = [p.ws, p.home, p.tmp, p.config, p.notes, p.outbox];
  return {
    network: {
      // Hosts written in the configuration, and the addresses they must not resolve to (private networks and so on,
      // D-48).
      ...addressPolicy(reachableHosts),
      deniedDomains: [],
      // Without these two, SOCKS, tunnels that are not TLS and forged Host headers could get around the decision on
      // each request (INV-02).
      refuseOpaqueTunnels: true,
      requireHostMatch: true,
      tlsTerminate: {},
      // The gateway replaces a one-time token on requests to the model relay (plain HTTP on this machine), which needs
      // a header added to plain requests. Real credentials still never go over plain connections: the gateway refuses
      // plain requests that would need one (gateway.md).
      allowPlaintextHeaderSet: true,
    },
    filesystem: {
      // The whole data directory (all sessions, the database) is unreadable, and only a few directories of this session
      // are writable; /tmp is a tmpfs private to each sandbox.
      denyRead: [...home.denyRead, dataDir, '/tmp'],
      // Repositories are searched in, and shared clones of, the service's mirrors, so this group's
      // mirrors are visible read-only (INV-06). This session's directories have to be listed too, since their
      // parent directories are not readable.
      allowRead: [...home.allowRead, ...mirrors, ...mine, p.inbox, p.bin],
      allowWrite: mine,
      denyWrite: brainOwned(p),
    },
  };
}

/**
 * Checks that the pid really is a process of this session (the system may have reused it): the command line has to
 * contain the given marker.
 */
export function isOurProcess(pid: number, marker: string): boolean {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(marker);
  } catch {
    return false;
  }
}
