// Connection settings (D-54): one set per system with its hosts, which addresses belong to which resource, and which
// credential to use. This is the only place where platforms differ.
// Stored in the service's database and written only by commands on the machine and by cards an admin clicks (INV-12);
// the gateway reads them anew for every request, so changes apply at once.
// Every change also adds a row to system_log, which is never deleted from: notifying admins and going back to the
// previous settings both rely on it.
import type { DatabaseSync } from 'node:sqlite';
import type { Category } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { hostMatches, isNeverHost } from './hosts.ts';
import { need } from './match.ts';

export interface Route {
  /**
   * `{x}` is a segment of the resource name, `:x` an ordinary segment, `:x+` one or more segments and only allowed at
   * the end. Appended to the api prefix.
   */
  path: string;
  /** GET only if not given. */
  method?: string[];
  /** The resource this address belongs to, such as `{owner}/{repo}`; can also be a fixed name. */
  resource: string;
  /**
   * Names of allowed parameters. All others are refused: they might point to another resource or act for someone else.
   */
  query?: string[];
  /** By method if not given: GET, HEAD and OPTIONS read, the rest write. Systems that query with POST must say read. */
  access?: 'read' | 'write';
}

export interface SystemConfig {
  name: string;
  /**
   * The category it is grouped under in the admin console. If not given, those with git count as code hosting and the
   * rest as internal systems.
   */
  category?: Category;
  /**
   * The address read by "Verify connection", in full: `https://grafana.corp/api/search`. Must be one of the listed
   * addresses that read.
   */
  check?: string;
  /**
   * One sentence on what is in it and which command accesses it. If given, agents in groups that can read it are told.
   */
  about?: string;
  /**
   * `git.corp` or `10.0.0.5:8443`. For internal systems both the domain and the `IP:port` it resolves to are needed, or
   * the sandbox will not connect.
   */
  hosts: string[];
  /**
   * The prefix of git repository addresses, such as `/`; when git has its own host, write `github.com/`, and only git
   * addresses are accepted there.
   */
  git?: string;
  /** The prefix of API addresses, such as `/api/v3`. */
  api?: string;
  routes: Route[];
  /**
   * Names of the credentials in secrets.json. With just one, give write, which is used for reading too; with only read,
   * writing is impossible; with neither, no credential is sent.
   */
  keys?: { read?: string; write?: string };
  /**
   * How to exchange tokens when that takes a secret of an app (issuers.ts); with it, keys is not given. key is the name
   * of the private key or App Secret in secrets.json.
   */
  issue?: { kind: 'github-app' | 'feishu-app'; id: string; key: string };
  /**
   * The full path of GraphQL. It does not show which resource it touches, so only platforms that issue small
   * credentials can have it: it reaches as far as the credential.
   */
  graphql?: string;
  /**
   * The authorization header of the API, `authorization: Bearer <value>` by default. git uses Basic with the user name
   * x-access-token by default.
   */
  auth?: { header?: string; prefix?: string; gitUser?: string };
  /** Headers the agent may send besides the common ones. */
  headers?: string[];
  /**
   * There is a superuser account behind it and the routes are the only defense: all attacks must be blocked when
   * connecting (probe.ts), and an admin confirms once more.
   */
  superuser?: boolean;
  /** Registered resources: `shop/order-service`, or a whole group `shop/*`. */
  resources: string[];
  /** Sensitive resources: readable only by chosen groups. */
  sensitive?: string[];
}

const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];
type Kind = 'text' | 'list' | 'map' | 'flag';
const FIELDS: Record<string, Kind> = {
  superuser: 'flag',
  name: 'text',
  about: 'text',
  category: 'text',
  check: 'text',
  hosts: 'list',
  git: 'text',
  api: 'text',
  keys: 'map',
  issue: 'map',
  graphql: 'text',
  auth: 'map',
  headers: 'list',
  resources: 'list',
  sensitive: 'list',
};
const ROUTE_FIELDS: Record<string, Kind> = {
  path: 'text',
  method: 'list',
  resource: 'text',
  query: 'list',
  access: 'text',
};

const CATEGORIES: Category[] = ['chat', 'code', 'cloud', 'monitor', 'database', 'public', 'internal'];

type Shape = Record<string, unknown>;

// Shown on the card for admins: line breaks and long text could push the real change out of sight.
const isText = (x: unknown) => typeof x === 'string' && x.length <= 200 && !/\p{C}/u.test(x);
const VALID: Record<Kind, (x: unknown) => boolean> = {
  text: isText,
  flag: (x) => typeof x === 'boolean',
  list: (x) => Array.isArray(x) && x.every(isText),
  map: (x) => !!x && typeof x === 'object' && Object.values(x).every(isText),
};

function check(v: Shape, fields: Record<string, Kind>, where: string) {
  for (const [k, x] of Object.entries(v)) {
    const kind = fields[k];
    if (!kind) throw new Error(tr`${where}: unknown field ${k}.`);
    if (!VALID[kind](x)) throw new Error(tr`${where}: ${k} has the wrong format.`);
  }
}

const VAR = /\{(\w+)\}/g;
const varsIn = (s: string) => [...s.matchAll(VAR)].map((m) => m[1] as string);

function checkRoute(r: Shape, i: number) {
  const where = tr`Route ${i + 1}`;
  check(r, ROUTE_FIELDS, where);
  const { path, resource, method = [], access } = r as unknown as Route;
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error(tr`${where}: path must start with /.`);
  const parts = path.split('/').slice(1);
  const bad = parts.find((p, n) => {
    if (/^:\w+\+$/.test(p)) return n !== parts.length - 1;
    return !(p === '' && parts.length === 1) && !/^(?:\{\w+\}|:\w+|[\w.~-]+)$/.test(p);
  });
  if (bad !== undefined) throw new Error(tr`${where}: ${path} contains "${bad}", which cannot be understood.`);
  if (typeof resource !== 'string' || !resource)
    throw new Error(tr`${where}: ${path} has no resource, so what it accesses is unknown.`);
  const missing = varsIn(resource).find((v) => !varsIn(path).includes(v));
  if (missing) throw new Error(tr`${where}: resource uses {${missing}}, which is not in path.`);
  const odd = method.find((m) => !METHODS.includes(m));
  if (odd) throw new Error(tr`${where}: unknown method ${odd}.`);
  if (access !== undefined && access !== 'read' && access !== 'write')
    throw new Error(tr`${where}: access must be read or write.`);
}

function checkHosts(hosts: string[] | undefined) {
  if (!hosts?.length) throw new Error(tr`hosts needs at least one host.`);
  for (const h of hosts) {
    if (!/^[a-z0-9.-]+(?::\d+)?$/.test(h))
      throw new Error(tr`The format of host ${h} is wrong; use git.corp or 10.0.0.5:8443.`);
    if (isNeverHost(h.replace(/:\d+$/, '')))
      throw new Error(tr`${h} is a cloud metadata address and cannot be connected.`);
  }
}

function checkIssue({ issue, graphql, keys }: SystemConfig) {
  if (graphql !== undefined && !/^(?:\/[\w.~-]+)+$/.test(graphql))
    throw new Error(tr`graphql must be a path, for example /graphql.`);
  if (graphql && issue?.kind !== 'github-app')
    throw new Error(tr`graphql needs a platform that issues temporary tokens; otherwise what it accesses is unknown.`);
  if (!issue) return;
  if (issue.kind !== 'github-app' && issue.kind !== 'feishu-app')
    throw new Error(tr`issue.kind must be github-app or feishu-app.`);
  if (!/^[\w.-]+$/.test(issue.id ?? '') || !issue.key)
    throw new Error(tr`issue needs id (the App ID) and key (the credential with the private key or App Secret).`);
  if (keys) throw new Error(tr`issue and keys cannot both be given.`);
}

/** Verifying the connection sends the credential, so it can only be a listed address of this very system that reads. */
function checkCheck(c: SystemConfig) {
  if (c.check === undefined) return;
  const url = URL.canParse(c.check) ? new URL(c.check) : undefined;
  const port = Number(url?.port || (url?.protocol === 'http:' ? 80 : 443));
  const own = url && /^https?:$/.test(url.protocol) && c.hosts.some((h) => hostMatches(h, url.hostname, port));
  if (!own || need(c, 'GET', c.check)?.access !== 'read')
    throw new Error(tr`check must be one of the addresses in routes that read, with protocol and host.`);
}

/**
 * Checks connection settings and throws what is wrong. Resource names are checked by policy when they are registered.
 */
export function parseSystem(value: unknown): SystemConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(tr`The connection settings must be a JSON object.`);
  const { routes, ...rest } = value as Shape;
  check(rest, FIELDS, tr`The connection settings`);
  const c = value as SystemConfig;
  if (!/^[a-z][a-z0-9-]*$/.test(c.name ?? ''))
    throw new Error(tr`name can only have lowercase letters, digits and hyphens, for example gitlab.`);
  checkHosts(c.hosts);
  if (c.git !== undefined && !/^(?:[a-z0-9.:-]+)?\/(?:[\w.~-]+\/)*$/.test(c.git))
    throw new Error(tr`git must be / or <host>/, ending in /.`);
  const gitHost = c.git?.slice(0, c.git.indexOf('/'));
  if (gitHost && !c.hosts.includes(gitHost)) throw new Error(tr`The host ${gitHost} used by git is not in hosts.`);
  if (c.api !== undefined && !/^(?:\/[\w.~-]+)+$/.test(c.api))
    throw new Error(tr`api must be a path without / at the end, for example /api/v4.`);
  checkIssue(c);
  if (c.superuser && (c.git || c.issue)) {
    // A superuser account can change the main branch and turn off protection, and CI triggered by a push runs with its
    // permissions; the gateway controls none of that (D-57).
    throw new Error(tr`Code hosting cannot use a superuser account. Create one limited to the repositories needed.`);
  }
  if (!Array.isArray(routes)) throw new Error(tr`routes must be an array; write [] if there are none.`);
  routes.forEach(checkRoute);
  if (!c.resources) throw new Error(tr`resources (the list of resources that can be accessed) is missing.`);
  if (c.category !== undefined && !CATEGORIES.includes(c.category))
    throw new Error(tr`category must be one of ${CATEGORIES.join(tr`, `)}.`);
  checkCheck(c);
  return c;
}

/** off: disabled by an admin; the settings and permissions stay but no request passes. */
export type System = SystemConfig & { off?: boolean };

/** One change to connection settings. */
export interface SystemChange {
  id: number;
  name: string;
  change: 'connect' | 'off' | 'on' | 'remove';
  /** `channel:id`; `cli:<system user>` for commands on the machine. */
  by: string;
  before: SystemConfig | undefined;
  after: SystemConfig | undefined;
  /**
   * Clicked on the card of a draft: the cards all admins have already show the result, so no further notice is needed.
   */
  draft: boolean;
}

export interface Systems {
  list(): System[];
  get(name: string): System | undefined;
  /**
   * Connects a system or replaces the one with the same name and returns the number of the change. c must have passed
   * parseSystem. A disabled one is enabled again unless keepOff is set.
   */
  connect(c: SystemConfig, by: string, o?: { draft?: boolean; keepOff?: boolean }): number;
  remove(name: string, by: string): boolean;
  /** Disables or enables, effective at once. Returns false if there is no such system. */
  setOff(name: string, off: boolean, by: string): boolean;
  /** Changes numbered after after, oldest first. */
  changes(after: number): SystemChange[];
  lastChange(): number;
}

export function createSystems(db: DatabaseSync): Systems {
  db.exec(`CREATE TABLE IF NOT EXISTS systems (
    name TEXT PRIMARY KEY, config_json TEXT NOT NULL, by TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`);
  const columns = db.prepare('PRAGMA table_info(systems)').all();
  if (!columns.some((c) => c.name === 'off')) db.exec('ALTER TABLE systems ADD COLUMN off INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS system_log (
    id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    name TEXT NOT NULL, change TEXT NOT NULL, by TEXT NOT NULL,
    before_json TEXT, after_json TEXT, draft INTEGER NOT NULL DEFAULT 0
  )`);
  const list = () =>
    db
      .prepare('SELECT config_json, off FROM systems ORDER BY name')
      .all()
      .map(
        (r): System => ({ ...(JSON.parse(String(r.config_json)) as SystemConfig), ...(r.off ? { off: true } : {}) }),
      );
  const get = (name: string) => list().find((s) => s.name === name);
  const log = (c: Omit<SystemChange, 'id'>) => {
    const json = (x: SystemConfig | undefined) => (x ? JSON.stringify(configOf(x)) : null);
    const r = db
      .prepare('INSERT INTO system_log (name, change, by, before_json, after_json, draft) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.name, c.change, c.by, json(c.before), json(c.after), c.draft ? 1 : 0);
    return Number(r.lastInsertRowid);
  };
  return {
    list,
    get,
    connect(c, by, { draft = false, keepOff = false } = {}) {
      const taken = list().find((s) => s.name !== c.name && s.hosts.some((h) => c.hosts.includes(h)));
      if (taken)
        throw new Error(
          tr`The host of ${c.name} already belongs to the system ${taken.name}, and can only belong to one.`,
        );
      const before = get(c.name);
      db.prepare(
        `INSERT INTO systems (name, config_json, by) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET
         config_json = excluded.config_json, by = excluded.by, at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      ).run(c.name, JSON.stringify(configOf(c)), by);
      if (!keepOff) db.prepare('UPDATE systems SET off = 0 WHERE name = ?').run(c.name);
      return log({ name: c.name, change: 'connect', by, before, after: c, draft });
    },
    setOff(name, off, by) {
      const now = get(name);
      if (!now) return false;
      db.prepare('UPDATE systems SET off = ? WHERE name = ?').run(off ? 1 : 0, name);
      if (!!now.off !== off) log({ name, change: off ? 'off' : 'on', by, before: now, after: now, draft: false });
      return true;
    },
    remove(name, by) {
      const before = get(name);
      if (!before) return false;
      db.prepare('DELETE FROM systems WHERE name = ?').run(name);
      log({ name, change: 'remove', by, before, after: undefined, draft: false });
      return true;
    },
    changes: (after) => db.prepare('SELECT * FROM system_log WHERE id > ? ORDER BY id').all(after).map(toChange),
    lastChange: () => Number(db.prepare('SELECT max(id) AS id FROM system_log').get()?.id ?? 0),
  };
}

/** Without the disabled mark, only the settings themselves. */
export function configOf({ off: _, ...c }: System): SystemConfig {
  return c;
}

function toChange(r: Record<string, unknown>): SystemChange {
  const config = (x: unknown) => (x === null ? undefined : (JSON.parse(String(x)) as SystemConfig));
  return {
    id: Number(r.id),
    name: String(r.name),
    change: r.change as SystemChange['change'],
    by: String(r.by),
    before: config(r.before_json),
    after: config(r.after_json),
    draft: !!r.draft,
  };
}

export const systemAt = (systems: System[], host: string, port: number) =>
  systems.find((s) => s.hosts.some((h) => hostMatches(h, host, port)));
