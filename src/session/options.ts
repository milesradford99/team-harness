// The parts session management needs and a few durations, given by brain when it assembles everything.
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessDesk,
  BackgroundJobs,
  ChangeHead,
  ChangeWatcher,
  ChannelAdapter,
  LocalProjects,
  NoteBook,
  TaskPageDesk,
  ToolIndex,
} from '../contracts/index.ts';
import type { KeepReport } from './analysis.ts';
import type { Crew } from './bots.ts';
import type { Topic } from './store.ts';

/** What can be replaced while session management is running (D-109). */
export interface Changeable {
  /** Every bot has its own (D-88). */
  crew: Crew;
  /** Only if a Harness repository is connected. */
  book?: NoteBook | undefined;
  /**
   * The task page is enabled (D-96): cards with results have "Got it", and a login link can be requested in a private
   * chat.
   */
  taskPage?: TaskPageDesk | undefined;
}

export interface SessionManagerOptions extends Changeable {
  db: DatabaseSync;
  /** Lock files are in <dataDir>/locks/. */
  dataDir: string;
  channel: ChannelAdapter;
  /** Access and approvals (implemented by policy). */
  desk: AccessDesk;
  /**
   * When the main chat gets a new session, keeps a copy of the conversation before the old directory is deleted
   * (implemented by executor); it is synchronous. Without it, nothing is kept. bot: which bot it belongs to.
   */
  keep?: (old: Topic, bot: string | undefined) => void;
  /** How many model requests a session has sent; needed when comparing notes. */
  requests: (sessionKey: string) => number;
  /** Projects without a remote (implemented by config, D-87). */
  projects: LocalProjects;
  /** Looks at the checks and reviews of pull requests (implemented by gateway, D-70). */
  watcher: ChangeWatcher;
  /**
   * Whether this commit of a pull request was pushed from this session's working directory (implemented by executor,
   * D-110).
   */
  pushed: (sessionKey: string, head: ChangeHead) => boolean;
  /**
   * Commands and services that keep running after a turn ends (implemented by executor, D-102); missing if this machine
   * cannot do it.
   */
  background?: BackgroundJobs | undefined;
  /** Keeps a bug report of Team Harness for the admin to submit (implemented by brain, D-136). */
  keepReport?: KeepReport | undefined;
  /** The list of server-side tools (implemented by tools, D-79). */
  toolIndex: ToolIndex;
  /**
   * The running version. With a new version the front gets a new session and the new prompts (D-84); missing when
   * running from source.
   */
  version?: string | undefined;
  /** How often to look at what is being waited for. */
  lookEveryMs?: number | undefined;
  /** How long to wait before each automatic retry after model requests were interrupted (retries.ts). */
  retryAfterMs?: number[] | undefined;
  /** Technical reasons of errors go here; the thread only gets plain words. */
  log?: (msg: string, level?: 'warn' | 'info') => void;
  /** If it took longer than this since the request, one more message notifies the requester (D-61). */
  remindAfterMs?: number;
  /**
   * For a turn of a scheduled task that nobody is watching, the admins are reminded each time it has run this long
   * (D-101).
   */
  runNoticeMs?: number | undefined;
  /** How long the instructions of a group count before they are read again (D-128). */
  supplementMs?: number | undefined;
  /** How long a turn of the front may take; after that the original words become a task (D-69). */
  frontLimitMs?: number | undefined;
}
