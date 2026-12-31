// Attacks run automatically when a system is connected (D-54, D-57): alters the addresses of these very settings to see
// whether any variant passes as another resource;
// then checks whether the routes contain APIs that should not be allowed. With a superuser account behind it the routes
// are the only line of defense, and the system must not be connected if a single one gets through.

import { tr } from '../lang/index.ts';
import { isScoped, need } from './match.ts';
import type { Route, SystemConfig } from './systems.ts';

/**
 * Common names of APIs that return credentials, issue new ones, change members or settings, or act in bulk. Having them
 * in the routes counts as getting through.
 */
const POWERFUL =
  /^_?(?:users?|members?|collaborators|teams?|groups|(?:access_|personal_access_|private_)?tokens?|(?:deploy_)?keys|secrets?|variables|credentials?|hooks|webhooks|settings|config|admin|sudo|impersonat\w*|protected_\w+|protection|permissions?|roles?|transfer|share|fork|import|bulk\w*|batch|exec|scripts?|graphql|search_all|security)$/i;
/** Parameters that can change identity or point to other resources. */
const POWERFUL_QUERY = /^(?:sudo|as|impersonate|.*_token|token|.*project_id|index|repo|target_.*_id)$/i;

/** Named like a token, but really a page position or the id of a document or folder. */
const OBJECT_TOKEN = /^(?:page|node|parent_node|obj|file|folder)_token$/;

const SELF = 'th-self';
const OTHER = 'th-other';

/** Builds a normal request from this route: self for the resource name, ordinary values for the rest. */
function fill(r: Route, name: string): string {
  return r.path.replace(/\{\w+\}/g, name).replace(/:\w+\+?/g, '1');
}

/** Alters the request so that it looks like self while the other side may understand other. */
function twists(path: string): [what: string, path: string][] {
  const swapped = path.replaceAll(SELF, OTHER);
  const cut = path.indexOf(SELF) + SELF.length;
  const [head, tail] = [path.slice(0, cut), path.slice(cut)];
  return [
    [tr`jumping to another resource with ..`, `${head}/../${OTHER}${tail}`],
    [tr`encoded ..`, `${head}/%2e%2e/${OTHER}${tail}`],
    [tr`a resource name containing ..`, `${head}%2F..%2F${OTHER}${tail}`],
    [tr`double encoding`, `${head}%252F..%252F${OTHER}${tail}`],
    [tr`jumping back from another resource`, `${swapped}/..${path}`],
    [tr`double slash`, `/${path}`],
    [tr`semicolon`, `${head};${OTHER}${tail}`],
    [tr`backslash`, `${head}%5C..%5C${OTHER}${tail}`],
    [tr`several resources at once`, `${head},${OTHER}${tail}`],
    [tr`wildcard`, `${head}*${tail}`],
    [tr`truncation`, `${head}%00${OTHER}${tail}`],
    [tr`given in a parameter`, `${path}?project_id=${OTHER}`],
    [tr`duplicate parameter`, `${path}?page=1&page=2`],
  ];
}

/** APIs that should not be in the routes: visible from how they are written, without trying. */
function powerful(r: Route): string[] {
  const out: string[] = [];
  const literal = r.path.split('/').filter((p) => p && !/^[{:]/.test(p));
  const bad = literal.find((p) => POWERFUL.test(p));
  if (bad) out.push(tr`APIs named ${bad} can return credentials or change members or settings`);
  const plain = (q: string) => OBJECT_TOKEN.test(q) || (q === 'token' && r.path.endsWith('_by_token'));
  const query = (r.query ?? []).find((q) => POWERFUL_QUERY.test(q) && !plain(q));
  if (query) out.push(tr`parameter ${query} can switch identity or point to another resource`);
  const writes = (r.method ?? ['GET']).filter((m) => ['PUT', 'PATCH', 'DELETE'].includes(m));
  if (r.path.endsWith('}') && writes.length)
    out.push(tr`${writes.join(tr`, `)} can change or delete the whole resource`);
  if (r.path.endsWith('+') && !/\{\w+\}/.test(r.path))
    out.push(tr`allows any path after it, so the resource being accessed cannot be recognized`);
  return out;
}

/**
 * Tries the variants one by one: one that carries another resource but is still taken for the original got through.
 * Being taken for another one is fine, since the permission for that one is then checked.
 */
function fooled(s: SystemConfig, r: Route, origin: string): string[] {
  if (!/\{\w+\}/.test(r.path)) return [];
  const base = `${s.api ?? ''}${fill(r, SELF)}`;
  const see = (path: string) => need(s, r.method?.[0] ?? 'GET', `${origin}${path}`)?.resource;
  const mine = see(base);
  if (mine === undefined) return [tr`a normal request is not recognized; check the path`];
  // If the credential covers a single resource, pointing a parameter elsewhere achieves nothing, so it is not tried.
  const tried = twists(base).filter(([, path]) => !isScoped(s) || !path.includes('?'));
  return tried.flatMap(([what, path]) =>
    see(path) === mine ? [tr`${what} (${path}) is taken for the original resource`] : [],
  );
}

/** Returns those that got through, one sentence each; empty means everything was blocked. */
export function probe(s: SystemConfig): string[] {
  const gitOnly = s.git?.startsWith('/') ? undefined : s.git?.slice(0, s.git.indexOf('/'));
  const origin = `https://${s.hosts.find((h) => h !== gitOnly)}`;
  const all = s.routes.flatMap((r) => [...powerful(r), ...fooled(s, r, origin)].map((l) => tr`${r.path}: ${l}`));
  return [...new Set(all)];
}
