// Repositories a session can use, and local projects without a remote (session, config, executor, D-05, D-60, D-87,
// D-127): every turn gets the list of what its group can read, and a task takes out only those it needs.
// Uses git's own shared clones: objects are only stored in the service's mirrors, and a session can read just the
// mirrors of its group.
import type { Identity } from './channel.ts';
import type { ResourceRef } from './policy.ts';

export interface SessionRepo {
  ref: ResourceRef;
  /**
   * Where it goes in the working directory, a relative path such as projects/order-service. A thread keeps the
   * one it was first given.
   */
  dir: string;
  /**
   * The real address without credentials; the clone's origin points to it, so pushes and pulls go through the gateway
   * as usual.
   */
  url: string;
  /**
   * The service's mirror (a bare repository). For one with a remote, its file `last-sync` holds when it was last
   * updated, in seconds since 1970.
   */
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
  /**
   * The same list from the mirrors as they are, without waiting for the network: they are updated after they are
   * used. Only a repository this machine has never fetched is fetched now, once; if that fails it is in failed until a
   * later update gets it. had: what this thread was given before, whose places stay the same.
   */
  list(refs: ResourceRef[], had: SessionRepo[]): Promise<{ repos: SessionRepo[]; failed: ResourceRef[] }>;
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
