// Manages server-side tools (D-79): enable, update, who can use them, disable. Cards, commands and the admin console
// all go through here, and each of them has already confirmed that it is an admin in person (INV-12).
// The table of tools is in the tools module, who can use them is in policy's relations; the two are kept in step here.
import type { DatabaseSync } from 'node:sqlite';
import { ownKey, type Secrets } from '../config/index.ts';
import type { GroupKey } from '../contracts/index.ts';
import { createSystems, isNeverHost } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { Grants } from '../policy/index.ts';
import { type Level, resourcesOf, TOOL_SYSTEM, type Tool, ToolStore } from '../tools/index.ts';
import { loginProblem } from './tool-logins.ts';

export const LEVELS: Record<Level, string> = {
  all: tr`all enabled groups`,
  named: tr`only the groups named`,
  sensitive: tr`only the groups named (sensitive)`,
};

/** Throws an explanation for what must not be enabled, whoever confirms it. */
export function refuseBadTool(db: DatabaseSync, t: Tool) {
  const own = Object.values(t.keys).find(ownKey);
  if (own)
    throw new Error(
      tr`${own} is a credential used by the service itself and cannot be used for tools. Save the credential under another name`,
    );
  const never = Object.values(t.connect).find((h) => isNeverHost(h.replace(/:\d+$/, '')));
  if (never) throw new Error(tr`${never} is a cloud metadata address and cannot be accessed`);
  if (createSystems(db).get(TOOL_SYSTEM))
    throw new Error(tr`There already is a connected system called ${TOOL_SYSTEM}; rename it first`);
}

/** Actions that write; the admin has to see them before enabling. */
export function writeNote(t: Tool): string[] {
  const writes = Object.entries(t.actions).flatMap(([k, a]) => (a.access === 'write' ? [k] : []));
  return writes.length
    ? [tr`Contains write actions: ${writes.join(tr`, `)}. Members without write access need an approval to run them.`]
    : [];
}

/** Credentials that are declared but not entered yet. */
export const missingKeys = (secrets: Secrets, t: Tool): string[] =>
  [...new Set(Object.values(t.keys))].filter((k) => !secrets.get(k));

/** Credentials not entered yet, and credentials shared with something else. */
export function toolWarnings(db: DatabaseSync, secrets: Secrets, t: Tool): string[] {
  const keys = [...new Set(Object.values(t.keys))];
  const missing = missingKeys(secrets, t);
  const systems = createSystems(db)
    .list()
    .flatMap((s) => [s.keys?.read, s.keys?.write, s.issue?.key].map((k) => ({ k, by: s.name })));
  const tools = new ToolStore(db)
    .list()
    .filter((e) => e.tool.name !== t.name)
    .flatMap((e) => Object.values(e.tool.keys).map((k) => ({ k, by: e.tool.name })));
  const shared = keys.flatMap((k) => {
    const users = [...new Set([...systems, ...tools].filter((x) => x.k === k).map((x) => x.by))];
    return users.length ? [tr`${k} (used by ${users.join(tr`, `)})`] : [];
  });
  const login = loginProblem(secrets.logins, t);
  return [
    ...(login
      ? [
          tr`${login}. An admin has to open the tool under "External tools" in the admin console and sign in; until then it cannot run.`,
        ]
      : []),
    ...(missing.length ? [tr`Credentials not set yet: ${missing.join(tr`, `)}. Until then the tool cannot run.`] : []),
    ...(shared.length ? [tr`Note: it uses credentials of other systems or tools: ${shared.join(tr`, `)}`] : []),
  ];
}

export class ToolAdmin {
  readonly #db: DatabaseSync;
  readonly #store: ToolStore;
  readonly #grants: Grants;
  readonly #by: string;

  /** by: who changes it, such as `feishu:on_x` or `cli:alice`. */
  constructor(db: DatabaseSync, by: string) {
    this.#db = db;
    this.#store = new ToolStore(db);
    this.#grants = new Grants(db, by);
    this.#by = by;
  }

  /** Enables or updates it. Groups that could use all resources before can also use the ones an update adds. */
  enable(t: Tool, level?: Level) {
    refuseBadTool(this.#db, t);
    const groups = this.groups(t.name);
    this.#store.save(t, this.#by, level);
    this.#register();
    for (const g of groups) this.allow(t.name, g);
  }

  turn(name: string, off: boolean): boolean {
    const known = this.#store.turn(name, off, this.#by);
    this.#register();
    return known;
  }

  remove(name: string): boolean {
    for (const g of this.groups(name)) this.allow(name, g, false);
    const known = this.#store.remove(name, this.#by);
    this.#register();
    return known;
  }

  setLevel(name: string, level: Level) {
    this.#store.setLevel(name, level, this.#by);
    this.#register();
  }

  #resources(name: string): string[] {
    const e = this.#store.get(name);
    return e ? resourcesOf(name, e.tool) : [];
  }

  /** Groups with access of their own: only those that can use every resource count. */
  groups(name: string): GroupKey[] {
    const [first = [], ...rest] = this.#resources(name).map((r) => this.#grants.readers(TOOL_SYSTEM, r));
    return first.filter((g) => rest.every((more) => more.includes(g)));
  }

  /** What is already there is not added again, so its origin is not replaced. */
  allow(name: string, group: GroupKey, on = true) {
    for (const r of this.#resources(name)) {
      if (this.#grants.readers(TOOL_SYSTEM, r).includes(group) !== on) this.#grants.letUse(group, r, on);
    }
  }

  /** Registers the resources of enabled tools; disabled ones are not registered and nobody can use them. */
  #register() {
    const enabled = this.#store.list().filter((e) => !e.off);
    this.#grants.registerTools(
      enabled.flatMap(({ tool, level }) => resourcesOf(tool.name, tool).map((name) => ({ name, level }))),
    );
  }
}
