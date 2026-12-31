// The manifest tool.json of a tool (D-79): which program it uses, which credentials it gets, which addresses it
// connects to, which actions it has, which resource each touches, and whether it reads or writes.
// The manifest is a promise to teams: fields may be added later but never change their meaning. Admins confirm exactly
// this and the full text of the program when enabling it.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Category, TextFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { BUILTINS } from './builtin.ts';
import { cliActions, cliSchema, readCommand, TAKEN } from './cli.ts';
import type { Site } from './vendors/builtin.ts';

export const MANIFEST = 'tool.json';
/** Subcommands of `th` itself. */
const RESERVED = ['list', 'search', 'help', 'check'];
const TOOL_NAME = /^[a-z][a-z0-9-]{0,30}$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** Set by the platform itself, so the manifest cannot use them. */
const OWN_ENV = /^(?:ARG_|TH_)|^(?:PATH|HOME|TMPDIR|SHLVL|NODE_OPTIONS|(?:HTTPS?|ALL|NO)_PROXY)$/;
const MAX_FILES = 100;
const MAX_BYTES = 4 * 1024 * 1024;

const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !/[\r\n]/.test(s), tr`cannot contain line breaks`);

const param = z.strictObject({
  /**
   * json: the value is JSON, for arrays and objects. file: a file in the workspace, of which the program gets the path.
   */
  type: z.enum(['string', 'number', 'boolean', 'json', 'file']),
  description: z.string().max(1000),
  options: z.array(z.string()).optional(),
  optional: z.boolean().optional(),
});

const action = z.strictObject({
  description: oneLine(300).optional(),
  access: z.enum(['read', 'write']),
  /** Which resource it touches: a fixed name, or `{parameter}`. If not given, the tool itself. */
  resource: z.string().optional(),
  input: z.record(z.string().regex(/^[A-Za-z][\w-]{0,40}$/), param).optional(),
});

const CATEGORIES = ['chat', 'code', 'cloud', 'monitor', 'database', 'public', 'internal'] as const satisfies Category[];

const schema = z.strictObject({
  description: oneLine(200),
  /**
   * The category it is grouped under in the admin console; internal systems if not given, and set by the platform for
   * built-in ones.
   */
  category: z.enum(CATEGORIES).optional(),
  /** One of four: its own program, an official command line, an MCP service, or a built-in one. */
  run: z.array(z.string().min(1)).min(1).optional(),
  mcp: z
    .union([z.strictObject({ command: z.array(z.string().min(1)).min(1) }), z.strictObject({ url: z.url() })])
    .optional(),
  cli: cliSchema.optional(),
  use: z.string().optional(),
  /** Environment variable name → an ordinary value. */
  env: z.record(z.string().regex(ENV_NAME), z.string()).default({}),
  /** Environment variable name → the name of a credential. */
  keys: z.record(z.string().regex(ENV_NAME), z.string().regex(/^[a-z][a-z0-9-]*$/)).default({}),
  /**
   * The token for the MCP service comes from signing in and replaces TOKEN in keys (D-97). scopes are the requested
   * permissions; if not given, what the other side suggests.
   */
  login: z
    .strictObject({
      scopes: z
        .array(z.string().regex(/^[!#-[\]-~]+$/))
        .min(1)
        .optional(),
    })
    .optional(),
  /** Variable name prefix → `host:port`. Programs that go through an HTTPS proxy may write `*.domain:port`. */
  connect: z
    .record(
      z.string().regex(ENV_NAME),
      z
        .string()
        .regex(
          /^(?:\*(?:\.[a-z0-9-]+){2,}|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):\d{1,5}$/,
          tr`must be "host:port" with the host in lowercase`,
        ),
    )
    .default({}),
  /** Which ones are allowed when an action gives the resource as `{parameter}`. */
  resources: z.array(z.string()).default([]),
  /** The read-only action run by "Verify connection", or the words of a read-only command. */
  check: z.array(z.string().min(1)).min(1).optional(),
  /** How many seconds a run may take at most. */
  timeout: z.number().int().min(1).max(600).default(60),
  actions: z.record(z.string().regex(/^[A-Za-z][\w.-]{0,63}$/), action).default({}),
});

export type Param = z.infer<typeof param>;
export interface Action {
  description: string;
  access: 'read' | 'write';
  resource?: string | undefined;
  input: Record<string, Param>;
}
export type Manifest = Omit<z.infer<typeof schema>, 'actions'> & { actions: Record<string, Action> };

export interface Tool extends Manifest {
  name: string;
  files: TextFile[];
  /** The digest of all files: it changes when the content does. */
  digest: string;
}

const zh = z.locales.zhCN().localeError;

/** Reads the files of a tool; path starts at the tool's own directory. Throws an explanation if something is wrong. */
export function parseTool(name: string, files: TextFile[]): Tool {
  if (!TOOL_NAME.test(name) || RESERVED.includes(name))
    throw new Error(
      tr`The tool name ${name} is not valid: it must start with a lowercase letter, contain only lowercase letters, digits and hyphens, and not be ${RESERVED.join(tr`, `)}`,
    );
  const size = files.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
  if (files.length > MAX_FILES || size > MAX_BYTES)
    throw new Error(
      tr`There are too many files or they are too large; at most ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB in total`,
    );
  const text = files.find((f) => f.path === MANIFEST)?.content;
  if (text === undefined) throw new Error(tr`${MANIFEST} is missing`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(tr`${MANIFEST} is not valid JSON: ${(e as Error).message}`);
  }
  const r = schema.safeParse(json, { error: zh });
  if (!r.success) {
    const said = r.error.issues.slice(0, 5).map((i) => tr`${i.path.join('.') || MANIFEST}: ${i.message}`);
    throw new Error(said.join(tr`. `));
  }
  const m = complete(r.data);
  if (m.cli && TAKEN.test(name))
    throw new Error(
      tr`An official command line cannot be named ${name}, which would hide the command of the same name in the sandbox`,
    );
  check(name, m);
  return { ...m, name, files, digest: digestOf(files) };
}

export const digestOf = (files: TextFile[]) => {
  const sorted = files
    .map(({ path, content, executable }) => [path, content, !!executable])
    .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex').slice(0, 16);
};

/**
 * The platform provides the actions and defaults of built-in tools; the manifest only says where to connect and which
 * credential to use.
 */
function complete(raw: z.infer<typeof schema>): Manifest {
  const ways = [raw.run, raw.cli, raw.mcp, raw.use].filter((x) => x !== undefined);
  if (ways.length !== 1) throw new Error(tr`Exactly one of run, cli, mcp and use must be given`);
  const actions = Object.fromEntries(
    Object.entries(raw.actions).map(([k, a]) => [k, { ...a, description: a.description ?? '', input: a.input ?? {} }]),
  );
  if (raw.cli && Object.keys(actions).length)
    throw new Error(tr`With cli, do not give actions; cli.read tells reading from writing`);
  if (raw.use === undefined) {
    const m = raw.cli ? { ...raw, actions: cliActions(raw.resources, raw.cli) } : { ...raw, actions };
    checkCheck(m);
    checkLogin(m);
    return m;
  }
  if (Object.keys(actions).length)
    throw new Error(tr`With a built-in tool, do not give actions; the platform provides them`);
  if (raw.category || raw.check)
    throw new Error(tr`With a built-in tool, do not give category and check; the platform provides them`);
  return fromBuiltin(raw, raw.use);
}

function fromBuiltin(raw: z.infer<typeof schema>, use: string): Manifest {
  const b = BUILTINS[use];
  if (!b) throw new Error(tr`There is no built-in tool named ${use}; available: ${Object.keys(BUILTINS).join(tr`, `)}`);
  if (b.resources && !raw.resources.length)
    throw new Error(tr`The built-in tool ${use} needs a list in resources: ${b.resources.label}`);
  const open = b.sites && openSites(b.sites, raw.resources);
  const cli =
    b.cli && (open ? { ...b.cli, read: b.cli.read.filter(open.has), write: b.cli.write.filter(open.has) } : b.cli);
  const own = cli ? { cli, actions: cliActions(raw.resources, cli) } : { actions: b.actions };
  const { category, mcp } = b;
  if (raw.login && !b.signIn) throw new Error(tr`The built-in tool ${use} does not support signing in`);
  const m = {
    ...{ ...raw, category, check: b.check, ...(open ? { resources: open.names, check: open.check } : {}) },
    ...(mcp ? { mcp } : {}),
    ...(b.timeout ? { timeout: Math.max(b.timeout, raw.timeout) } : {}),
    ...{ connect: { ...b.connect, ...open?.connect, ...raw.connect }, env: { ...b.env, ...raw.env } },
    ...own,
  };
  const lacks = [
    ...b.needs.env.filter((k) => !m.env[k]).map((k) => `env.${k}`),
    ...b.needs.keys.filter((k) => !m.keys[k] && !raw.login).map((k) => `keys.${k}`),
    ...b.needs.connect.filter((k) => !m.connect[k]).map((k) => `connect.${k}`),
  ];
  if (lacks.length) throw new Error(tr`The built-in tool ${use} also needs: ${lacks.join(tr`, `)}`);
  checkLogin(m);
  return m;
}

/** The token may only be sent to this service over HTTPS, and there cannot be two sources for it. */
function checkLogin(m: Manifest) {
  if (!m.login) return;
  if (!m.mcp || !('url' in m.mcp) || !m.mcp.url.startsWith('https://'))
    throw new Error(tr`login can only be used for MCP services connected at an HTTPS address`);
  if (m.keys.TOKEN) throw new Error(tr`Only one of login and TOKEN in keys can be given`);
}

/**
 * Connects only to the addresses of the open sites, and verifies the connection with the first. Sites dropped in an
 * update do not count; the rest keep working.
 */
function openSites(sites: Record<string, Site>, resources: string[]) {
  const names = resources.filter((r) => Object.hasOwn(sites, r));
  const first = sites[names[0] ?? ''];
  if (!first) throw new Error(tr`There is no usable site; available: ${Object.keys(sites).join(tr`, `)}`);
  const connect = names.flatMap((n) =>
    (sites[n] as Site).hosts.map((h, i) => [`${n.toUpperCase().replaceAll('-', '_')}_${i + 1}`, `${h}:443`]),
  );
  return {
    names,
    check: first.check,
    connect: Object.fromEntries(connect.map(([k, v]) => [`SITE_${k}`, v])) as Record<string, string>,
    has: (command: string) => names.includes(command.split(' ')[0] as string),
  };
}

/** Verifying the connection runs as soon as an admin clicks, so it must only read and must not lack parameters. */
function checkCheck(m: Manifest) {
  if (!m.check) return;
  if (m.mcp) throw new Error(tr`With an MCP service, do not give check; its list of tools is read to verify it`);
  if (m.cli) {
    if (readCommand(m.cli, [], m.check).access !== 'read') throw new Error(tr`check must be a command that only reads`);
    return;
  }
  const a = m.actions[m.check[0] as string];
  if (a?.access !== 'read' || m.check.length > 1 || Object.values(a.input).some((p) => !p.optional))
    throw new Error(tr`check must be the name of an action that only reads and has no required parameters`);
}

function checkAction(k: string, a: Action, m: Manifest) {
  if (m.mcp && Object.values(a.input).some((p) => p.type === 'file'))
    throw new Error(tr`actions.${k}: parameters cannot have type file with an MCP service`);
  if (!m.mcp && !a.description) throw new Error(tr`actions.${k} has no description`);
  const by = byParam(a);
  if (by === undefined) return;
  if (!m.mcp && !m.cli && (!a.input[by] || a.input[by].optional))
    throw new Error(tr`The resource of actions.${k} comes from the parameter ${by}, which must be required`);
  if (!m.resources.length)
    throw new Error(tr`The resource of actions.${k} comes from a parameter, so resources must list the allowed ones`);
}

function check(name: string, m: Manifest) {
  if (!Object.keys(m.actions).length)
    throw new Error(
      m.mcp
        ? tr`actions must list the MCP tools to open, with access read or write for each`
        : tr`actions cannot be empty`,
    );
  const vars = [...Object.keys(m.env), ...Object.keys(m.keys)];
  for (const p of Object.keys(m.connect)) vars.push(`${p}_HOST`, `${p}_PORT`, `${p}_ADDR`);
  const own = vars.find((v) => OWN_ENV.test(v));
  if (own) throw new Error(tr`The environment variable ${own} is set by the platform; use another name`);
  const twice = vars.find((v, i) => vars.indexOf(v) !== i);
  if (twice) throw new Error(tr`The environment variable ${twice} is given twice`);
  for (const [k, a] of Object.entries(m.actions)) checkAction(k, a, m);
  const names = resourcesOf(name, m);
  const bad = names.find((r) => !/^[\p{L}\p{N}_~+@.-]+(?:\/[\p{L}\p{N}_~+@.-]+)*$/u.test(r));
  if (bad)
    throw new Error(tr`The resource name ${bad} is not valid; it can only have letters, digits and _ ~ + @ . - /`);
}

/** The parameter the resource comes from; undefined if it is fixed. */
export const byParam = (a: Action) => /^\{(.+)\}$/.exec(a.resource ?? '')?.[1];

/** All resources to register for this tool, written `<tool>` or `<tool>/<resource>`. */
export function resourcesOf(name: string, m: Manifest): string[] {
  const of = (a: Action) => {
    if (byParam(a) !== undefined) return m.resources.map((r) => `${name}/${r}`);
    return [a.resource ? `${name}/${a.resource}` : name];
  };
  return [...new Set(Object.values(m.actions).flatMap(of))].map((r) => r.toLowerCase());
}
