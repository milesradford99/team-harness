// Watching merge requests (session and gateway, D-70, D-110): after a task ends the service keeps an eye on them and
// wakes the task when there is a result or a change.
// This involves neither the model nor the sandbox; waking only reports the state, and the agent reads logs and comments
// itself. No platform's name appears here.
import type { ResourceRef } from './policy.ts';

/** A merge request. */
export interface ChangeRef {
  /** The repository it is in. policy decides whether it can be viewed (AccessDesk.canRead). */
  ref: ResourceRef;
  number: number;
  url: string;
}

/** The merge request as it is now. */
export interface ChangeState {
  state: 'open' | 'merged' | 'closed';
  /**
   * Checks on the latest commit: none, there are none; running, some have not finished; failed, all finished and some
   * did not pass; unstarted, all that did not pass were never started by the platform, for example because the account
   * ran out of quota.
   */
  checks: 'none' | 'running' | 'passed' | 'failed' | 'unstarted';
  /** The latest commit and its branch. */
  head: ChangeHead;
  /** Conflicts with the target branch; missing if the platform has not worked it out yet. */
  conflict?: boolean;
  /** When it was created (ms); missing if the platform did not say. */
  createdAt?: number;
  /** All reviews and comments. */
  feedback: Feedback[];
}

export interface ChangeHead {
  sha: string;
  branch: string;
}

/**
 * A review or comment on the merge request. Its content is not here: other people wrote it, and the agent reads it
 * itself.
 */
export interface Feedback {
  id: string;
  /** review is a formally submitted review; comment is an ordinary comment or one on a line of code. */
  kind: 'review' | 'comment';
  /** When it was written (ms). */
  at: number;
  /** Has no body, for example only an approval. */
  empty: boolean;
  /** Written by a member of the repository or a bot; comments by passers-by do not count. */
  trusted: boolean;
  /**
   * By the same account that opened this merge request. The team shares one account, so this may be a person or the
   * agent.
   */
  byAuthor: boolean;
}

export interface ChangeWatcher {
  /** The merge request in a connected and readable repository this URL points to; undefined if there is none. */
  find(url: string): ChangeRef | undefined;
  /**
   * Looks once with the service's own read-only credential. Throws if it cannot, with the reason for people to read.
   */
  look(change: ChangeRef): Promise<ChangeState>;
}
