// The difference between two sets of connection settings, written so that people can go through it item by item: this
// is what admins see on the card (D-57).
// Compares field by field and lists unknown fields too: if one were left out, what the admin approves would not be what
// they saw.

import { tr } from '../lang/index.ts';
import type { Route, SystemConfig } from './systems.ts';

const LABEL: Record<string, string> = {
  about: tr`Purpose`,
  category: tr`Category`,
  check: tr`Address read when verifying the connection`,
  hosts: tr`Hosts`,
  resources: tr`Business repositories (readable by enabled groups)`,
  sensitive: tr`Sensitive repositories (readable only by chosen groups)`,
  headers: tr`Allowed request headers`,
  routes: tr`Routes`,
  keys: tr`Credentials`,
  issue: tr`Issuing temporary tokens`,
  graphql: 'GraphQL',
  git: tr`Prefix of git addresses`,
  api: tr`Prefix of API addresses`,
  auth: tr`Authorization header`,
};

function routeText(r: Route): string {
  const known = new Set(['path', 'method', 'resource', 'query', 'access']);
  const rest = Object.entries(r).filter(([k]) => !known.has(k));
  const access = { read: tr`, counts as reading`, write: tr`, counts as writing` }[String(r.access)] ?? '';
  const query = r.query?.length ? tr`, query ${r.query.join(tr`, `)}` : '';
  const more = rest.length ? tr`, ${JSON.stringify(Object.fromEntries(rest))}` : '';
  return tr`${(r.method ?? ['GET']).join(tr`, `)} ${r.path} (${r.resource}${access}${query}${more})`;
}

const show = (v: unknown): string => {
  if (v === undefined) return tr`none`;
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return Object.entries(v)
      .map(([k, x]) => `${k}=${show(x)}`)
      .join(tr`; `);
  }
  return JSON.stringify(v);
};

function lists(label: string, a: string[], b: string[]): string[] {
  const gone = a.filter((x) => !b.includes(x)).map((x) => tr`${label}: removed ${x}`);
  const added = b.filter((x) => !a.includes(x)).map((x) => tr`${label}: added ${x}`);
  const moved = !gone.length && !added.length && JSON.stringify(a) !== JSON.stringify(b);
  return [...gone, ...added, ...(moved ? [tr`${label}: order or duplicates changed`] : [])];
}

function field(name: string, a: unknown, b: unknown): string[] {
  const label = LABEL[name] ?? name;
  if (name === 'routes')
    return lists(label, ((a as Route[]) ?? []).map(routeText), ((b as Route[]) ?? []).map(routeText));
  if (name === 'superuser')
    return !a === !b ? [] : [b ? tr`Marked as a superuser account` : tr`No longer marked as a superuser account`];
  if (Array.isArray(a) || Array.isArray(b)) return lists(label, (a as string[]) ?? [], (b as string[]) ?? []);
  if (show(a) === show(b)) return [];
  return [a === undefined ? tr`${label}: ${show(b)}` : tr`${label}: ${show(a)} changed to ${show(b)}`];
}

/**
 * Every change from before to after; empty means they are the same. Without before it is a new connection and
 * everything is listed.
 */
export function diffSystem(before: SystemConfig | undefined, after: SystemConfig): string[] {
  const a: Record<string, unknown> = { ...before };
  const b: Record<string, unknown> = { ...after };
  const names = new Set([...Object.keys(LABEL), ...Object.keys(a), ...Object.keys(b)]);
  names.delete('name');
  return [...names].flatMap((n) => field(n, a[n], b[n]));
}
