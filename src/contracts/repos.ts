// Repositories placed in advance, and local projects without a remote (session, config, executor, D-05, D-60, D-87):
// when a thread starts, the git repositories its group can read are placed in the working directory.
// Uses git's own shared clones: objects are only stored in the service's mirrors, and a session can read just the
// mirrors of its group.
import type { Identity } from './channel.ts';
import type { ResourceRef } from './policy.ts';

export interface SessionRepo {
  ref: ResourceRef;
  /**
   * Where it goes in the working directory, a relative path such as projects/order-service. A thread that has started
   * keeps the one it started with.
   */
  dir: string;
  /**
   * The real address without credentials; the clone's origin points to it, so pushes and pulls go through the gateway
   * as usual.
   */
  url: string;
  /** The service's mirror (a bare repository). */
  mirror: string;
  /** What a local project is for, one sentence written when it was created. */
  about?: string;
}

export interface RepoShelf {
  /**
   * Updates the git repositories among these resources to the latest. Skips those that are not git repositories; those
   * that cannot be fetched are listed in failed and do not affect the rest.
   */
  prepare(refs: ResourceRef[]): Promise<{ repos: SessionRepo[]; failed: ResourceRef[] }>;
}

/**
 * Projects without a remote repository, kept by the service, which acts as their git remote (implemented by config,
 * D-87).
 */
export interface LocalProjects {
  /** Creates an empty one; undefined if the name is taken. AccessDesk.claim registers its permissions separately. */
  create(p: { name: string; about: string; by: Identity }): Promise<SessionRepo | undefined>;
  /** The permissions could not be registered: removes the one just created. */
  discard(name: string): void;
}
