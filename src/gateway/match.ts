// What a request wants: maps the method and address to "which resource, read or write" using the connection settings
// (D-54). No platform's name appears here.
// Fixed credentials only accept the listed addresses: allowing everything and excluding some leaks, and in a trial 15
// of 33 altered addresses got through (docs/evidence.md).
// Credentials issued each time for a single repository need no such list: the platform limits what they can touch, and
// here it only has to be certain which repository it is and whether it reads or writes.
import type { Access, Need } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Route, SystemConfig } from './systems.ts';

export const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface Match {
  resource: string;
  access: Access;
  /** This is a git address, authorized with Basic. */
  git: boolean;
}

/**
 * Whether an address is written regularly: if any segment, decoded once, still has encoding, `..`, empty segments,
 * semicolons, backslashes or control characters, it is not accepted.
 * Better to refuse than to guess how the other side reads it, or the gateway may see a different resource from the one
 * the other side acts on.
 */
function wellFormed(url: URL): boolean {
  for (const seg of url.pathname.split('/').slice(1)) {
    let v: string;
    try {
      v = decodeURIComponent(seg);
    } catch {
      return false;
    }
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this must block
    if (/[%\\;?#\x00-\x1f\x7f]/.test(v) || v.split('/').some((x) => x === '' || x === '.' || x === '..')) return false;
  }
  return true;
}

/** Whether the issued credential only covers the one resource of this request. */
export const isScoped = (s: SystemConfig) => s.issue?.kind === 'github-app';

/**
 * Which resource this address belongs to, listed or not: it counts if the segments holding the resource name in the
 * routes match.
 * Only used in two places: letting a request pass when the credential covers just this resource, and explaining why an
 * unlisted address is refused.
 */
export function resourceAt(s: SystemConfig, url: URL): string | undefined {
  if (!wellFormed(url) || onGitHost(s, url)) return undefined;
  for (const r of s.routes) {
    const parts = r.path.split('/');
    const base = parts.slice(0, parts.findLastIndex((p) => /^\{\w+\}$/.test(p)) + 1);
    if (!base.length) continue;
    const vars =
      matchPath(`${s.api ?? ''}${base.join('/')}`, url.pathname) ??
      matchPath(`${s.api ?? ''}${base.join('/')}/:rest+`, url.pathname);
    const resource = vars && resourceOf(r, vars);
    if (resource) return plain(resource);
  }
  return undefined;
}

/** When git has its own host, only git addresses are accepted there. */
const onGitHost = ({ git }: SystemConfig, url: URL) =>
  !!git && !git.startsWith('/') && git.slice(0, git.indexOf('/')) === url.host;

/** Returns what each `{x}` is if it matches, undefined if not. There is no way to write "allow all the rest". */
function matchPath(pattern: string, pathname: string): Map<string, string> | undefined {
  const p = pattern.split('/');
  const a = pathname.split('/');
  if (p.at(-1)?.endsWith('+') ? a.length < p.length : a.length !== p.length) return undefined;
  const vars = new Map<string, string>();
  for (const [i, want] of p.entries()) {
    const name = /^\{(\w+)\}$/.exec(want)?.[1];
    if (name) vars.set(name, decodeURIComponent(a[i] as string));
    else if (!want.startsWith(':') && want !== a[i]) return undefined;
  }
  return vars;
}

/**
 * The resource name: when it is made of several parts, no part may contain `/`, or `a/b` plus `c` could not be told
 * from `a` plus `b/c`.
 */
function resourceOf(r: Route, vars: Map<string, string>): string | undefined {
  if (vars.size > 1 && [...vars.values()].some((v) => v.includes('/'))) return undefined;
  return r.resource.replace(/\{(\w+)\}/g, (_, n: string) => vars.get(n) as string);
}

/** On platforms `x.git`, `x.wiki` and `x` are the same repository, and so they are for permissions. */
const plain = (resource: string) => resource.toLowerCase().replace(/\.(?:git|wiki)$/, '');

/**
 * Addresses of git over HTTP are the same on all platforms: the repository path plus a few fixed endings. Only looks at
 * the address and does not read what is pushed.
 */
export function matchGit(method: string, url: URL): { path: string; access: Access } | undefined {
  const m = /^\/(.+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(url.pathname);
  if (!m) return undefined;
  const info = m[2] === 'info/refs';
  // There may be only one service: with duplicates the other side might take the other one.
  if ([...url.searchParams.keys()].some((k, i) => !info || k !== 'service' || i)) return undefined;
  const service = info ? url.searchParams.get('service') : m[2];
  if (method !== (info ? 'GET' : 'POST')) return undefined;
  if (service !== 'git-upload-pack' && service !== 'git-receive-pack') return undefined;
  return { path: m[1] as string, access: service === 'git-receive-pack' ? 'write' : 'read' };
}

function gitNeed(s: SystemConfig, method: string, url: URL): Match | undefined {
  if (s.git === undefined) return undefined;
  const at = s.git.indexOf('/');
  const prefix = s.git.slice(at);
  if ((at > 0 && s.git.slice(0, at) !== url.host) || !url.pathname.startsWith(prefix)) return undefined;
  const g = matchGit(method, url);
  if (!g) return undefined;
  const name = decodeURIComponent(g.path.slice(prefix.length - 1));
  return { resource: plain(name), access: g.access, git: true };
}

/**
 * Returns undefined for addresses, methods and parameters that are not listed (unless the credential covers a single
 * resource) or are written irregularly. href is exactly what the client wrote.
 */
export function need(s: SystemConfig, method: string, href: string): Match | undefined {
  const url = new URL(href);
  // The gateway decides on the normalized address while the other side receives the original, so the two must be the
  // same (otherwise `other-repo/../this-repo` would be taken for this repository).
  if (url.href !== href || !wellFormed(url)) return undefined;
  const g = gitNeed(s, method, url);
  if (g) return g;
  if (onGitHost(s, url)) return undefined;
  const byMethod = READS.has(method) ? 'read' : 'write';
  const listed = listedNeed(s, method, url, byMethod);
  if (listed || !isScoped(s)) return listed;
  const resource = resourceAt(s, url);
  return resource === undefined ? undefined : { resource, access: byMethod, git: false };
}

/** Listed in the routes. */
function listedNeed(s: SystemConfig, method: string, url: URL, byMethod: Access): Match | undefined {
  const names = [...url.searchParams.keys()];
  // With duplicate parameters, the gateway and the other side might each take a different one.
  if (new Set(names).size !== names.length) return undefined;
  const asked = method === 'HEAD' ? 'GET' : method;
  for (const r of s.routes) {
    if (!(r.method ?? ['GET']).includes(asked)) continue;
    const vars = matchPath(`${s.api ?? ''}${r.path}`, url.pathname);
    if (!vars) continue;
    if (names.some((k) => !(r.query ?? []).includes(k))) return undefined;
    const resource = resourceOf(r, vars);
    if (!resource) return undefined;
    return { resource: plain(resource), access: r.access ?? byMethod, git: false };
  }
  return undefined;
}

/**
 * The words on the approval card. The first request of a git push is a GET, and copying the method would leave people
 * wondering what they approve.
 */
export function requestText(method: string, url: URL, need: Need, projects?: string): string {
  const git = matchGit(method, url);
  const at =
    url.host === projects && need.kind === 'resource' ? tr`local project ${need.ref.name}` : `${url.host}/${git?.path}`;
  return git?.access === 'write' ? tr`git push to ${at}` : `${method} ${url.host}${url.pathname}`;
}
