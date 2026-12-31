// The contract for server-side tools (tools, executor, session, D-79): starting a tool process, and the catalog given
// to the agent when a thread starts.
// Tool processes have a sandbox of their own, separate from the agent's (INV-17); who may call what is decided by the
// permission contract in policy.ts.
import type { TextFile } from './harness.ts';
import type { GroupKey } from './policy.ts';

/**
 * A program downloaded from an official address, with version and checksum fixed; only for tool processes, never in the
 * shared environment.
 */
export interface Program {
  /**
   * .tar.gz and .tgz are unpacked; anything else is a single executable named after the last segment of the address.
   */
  url: string;
  sha256: string;
  /** The directory of the program inside the archive; the top level if not set. */
  bin?: string;
}

/**
 * A workspace file passed along with a call: its content was read inside the sandbox, and the tool process never
 * touches the agent's directory.
 */
export interface AttachedFile {
  /** A relative path without `..` or hidden files. */
  path: string;
  content: Uint8Array;
}

/** The process to start for one call. */
export interface ToolProcess {
  /** The tool's program files, placed in a read-only directory where the process starts. */
  files: TextFile[];
  /**
   * Files passed along with the command, placed next to the program files; the call is refused if a name clashes with a
   * program file.
   */
  attached?: AttachedFile[];
  argv: string[];
  /** The environment variables of this process, including the declared credentials. */
  env: Record<string, string>;
  /**
   * Addresses it can connect to: variable name prefix → `host:port`, where HTTPS hosts may be written `*.domain`.
   * Nothing else can be reached.
   */
  connect: Record<string, string>;
  /** Where the programs that come with the platform are, read-only. */
  programs?: string[];
  /** Programs to download first and put on PATH. */
  install?: Program[];
  /**
   * Needs a browser tab signed in to these websites (D-93); the process connects to it through `BROWSER_HOST`,
   * `BROWSER_PORT` and `BROWSER_TAB`.
   */
  browser?: { hosts: string[] };
  input: string;
  timeoutMs: number;
  /** At most this many bytes each for standard output and standard error; the process is stopped beyond that. */
  maxOutput: number;
}

export interface ToolOutcome {
  /** No exit code if it was stopped. */
  code: number | null;
  out: string;
  err: string;
  /** Why it was stopped. */
  stopped?: 'timeout' | 'output';
}

export interface ToolRunner {
  /** Throws if the sandbox cannot start; errors of the program itself show in the exit code. */
  run(p: ToolProcess): Promise<ToolOutcome>;
  /**
   * Downloads in advance, so the first call does not have to wait. Skips what is already there; throws if a download
   * fails or a checksum does not match.
   */
  install(programs: Program[]): Promise<void>;
  /** Deletes programs that have not been used for a long time, except those in keep. */
  tidy(keep: Program[]): void;
}

/**
 * The result of signing in (D-97), stored in `<data directory>/logins/`. Only the service uses the refresh token; it is
 * never given to the agent or to tool processes (INV-22).
 * The addresses for refreshing and revoking are fixed at sign-in and never asked for again, so that tokens cannot be
 * sent elsewhere if the other side's public information changes.
 */
export interface ToolLogin {
  /** The MCP service that was signed in to. If the address in the declaration changes, this can no longer be used. */
  server: string;
  /** The authorization service, and where to exchange and revoke tokens. */
  issuer: string;
  tokenUrl: string;
  revokeUrl?: string;
  /** The identity obtained by automatic registration; refreshing must use the same one. */
  client: { id: string; secret?: string; redirect: string; method?: string };
  resource?: string;
  access: string;
  refresh?: string;
  /** When the access token expires (ms); missing if the other side did not say. */
  until?: number;
  /** Who is signed in and to which workspace; missing if the other side does not provide it. */
  account?: string;
  /** When it was signed in and last refreshed (ms). */
  at: number;
  renewed: number;
  /** The date by which signing in again is needed, YYYY-MM-DD; not set if there is no limit. */
  expires?: string;
  /** The other side no longer accepts this authorization, for the reason given here; it is not tried again. */
  lost?: string;
}

export interface ToolIndex {
  /**
   * The catalog appended to the system prompt: which tools and systems this group can use, and how to look up their
   * usage. Every turn of a session gets the one from its first turn; undefined if nothing is available.
   * look: the session only has read-only tools and cannot run commands, so it is only told what the tasks it starts can
   * use. bot: which bot, not set for the first (D-88).
   */
  guide(sessionKey: string, group: GroupKey, o: { look: boolean; bot: string | undefined }): string | undefined;
  /**
   * Commands this group can type directly → the tool behind each, such as `aliyun` → `aliyun`. Reflects what is enabled
   * now and may differ from turn to turn.
   */
  commands(group: GroupKey, bot: string | undefined): Record<string, string>;
}
