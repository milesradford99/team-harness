// The address and authorization header the service itself uses to fetch or push a repository: placing repositories in
// advance, and moving local projects to code hosting.
import type { Access, ResourceRef } from '../contracts/index.ts';
import type { Issuers } from './issuers.ts';
import type { Systems } from './systems.ts';
import { credentialHeader, gitUrl } from './verdict.ts';

export interface GitSource {
  url: string;
  header?: [string, string];
}

/**
 * Returns undefined if this resource is not a git repository or the platform is disabled. Throws if no credential can
 * be obtained.
 */
export async function gitAccess(
  systems: Systems,
  issuers: Pick<Issuers, 'key'>,
  ref: ResourceRef,
  access: Access,
): Promise<GitSource | undefined> {
  const s = systems.list().find((x) => x.name === ref.system);
  if (s?.git === undefined || s.off) return undefined;
  const key = await issuers.key(s, ref.name, access);
  const url = gitUrl(s, ref.name);
  return key ? { url, header: credentialHeader(s, key.value, true) } : { url };
}

/**
 * For placing repositories in advance. Gives the address even if no credential can be obtained: if the latest cannot be
 * fetched, the previous local copy is used.
 */
export const gitSource = (systems: Systems, issuers: Pick<Issuers, 'key'>, ref: ResourceRef) =>
  gitAccess(systems, issuers, ref, 'read').catch(() => gitAccess(systems, { key: async () => undefined }, ref, 'read'));
