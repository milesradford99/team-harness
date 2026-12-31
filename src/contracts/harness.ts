// The contract for the Harness repository and session content (config, memory, session, executor, D-52, D-58).
// The service puts together what goes into a session when a thread starts: the rules and skills on the main branch,
// plus the enabled notes on the memory branch.
// There is only text and scripts here, no permissions: admin lists, network rules and Claude Code settings written in
// the repository are never read (INV-12).
import type { Identity } from './channel.ts';

/** A text file in the repository or the session directory; path is relative. */
export interface TextFile {
  path: string;
  content: string;
  executable?: boolean;
}

/**
 * The content of a session. Fixed when the thread starts and unchanged from then on, so as not to break Claude Code's
 * cache.
 */
export interface Workspace {
  /** AGENTS.md in the root of the session. */
  agentsMd: string;
  /**
   * Appended to Claude Code's system prompt: what the service itself has to say, separate from the rules written by the
   * team.
   */
  systemAppend: string;
  /** Placed in `.claude/skills/`; path starts with the name of the skill. */
  skills: TextFile[];
  /**
   * Placed in `global/` and `group/` of the notes directory (Claude Code's auto memory directory) when the thread
   * starts. A disabled note is simply missing here.
   */
  notes: TextFile[];
}

/** The rules and skills on the main branch. */
export interface HarnessRules {
  agentsMd: string;
  skills: TextFile[];
}

/**
 * The service's own copy of the Harness repository. The sandbox can read neither this copy nor the credential the
 * service uses.
 */
export interface HarnessRepo {
  /** The address of the repository without credentials, for the agent to clone. */
  readonly url: string;
  /** Fetches the latest from the remote. If that fails, keeps the previous copy and returns the reason. */
  refresh(): Promise<string | undefined>;
  rules(): Promise<HarnessRules>;
  /** All files on the memory branch; empty if the branch does not exist yet. */
  notes(): Promise<TextFile[]>;
  /**
   * Commits to the memory branch once and pushes; an undefined content deletes the file. Throws if the push fails,
   * leaving nothing behind locally.
   */
  commitNotes(changes: { path: string; content: string | undefined }[], message: string, by: Identity): Promise<void>;
}
