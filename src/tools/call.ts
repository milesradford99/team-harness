// One `th` command typed by the agent (D-79): searching the catalog, looking up usage, or calling. A call checks the
// arguments, asks for permission, starts the tool process, and is always recorded (INV-05).
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { ActionCall, AttachedFile, Authorizer, Grounds, Identity, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { type Args, parseArgs } from './args.ts';
import { markOf, previewOf } from './attached.ts';
import { actionHelp, helpText, listText, searchText } from './catalog.ts';
import { type Cli, digestOfCommand, readCommand } from './cli.ts';
import { describeTool } from './describe.ts';
import { type Action, byParam, MANIFEST, parseTool, type Tool } from './manifest.ts';
import { Pace, pausedText, type Visit } from './pace.ts';
import { type Ran, type Runs, siteOf } from './run.ts';
import type { CallRecord, ToolStore } from './store.ts';

/** The system tools are registered under in the permissions. */
export const SYSTEM = 'tools';
/** How much of each argument is kept in the records. */
const MAX_LOGGED = 2000;

/** Who called it in which turn: from the gateway's tag, not from the request (INV-07). */
export interface Caller {
  sessionKey: string;
  turnId: number;
  commander: Identity;
  readOnly?: boolean;
}

export interface Reply {
  ok: boolean;
  text: string;
}
const no = (text: string): Reply => ({ ok: false, text });

/** A checked call, ready to ask for permission. */
interface Ready {
  /** The action name in the records. */
  name: string;
  access: 'read' | 'write';
  ref: ResourceRef;
  /** Shown on the approval request. */
  call: ActionCall;
  /** The command typed by the agent, for the log. */
  line: string;
  shown: Record<string, string>;
  /** Needs the logged-in browser: queues and limits (pace.ts). */
  visit?: Visit | undefined;
  run(): Promise<Ran>;
}

/** Lets people writing tools see whether the manifest is right; only checks, enables nothing. */
function checked([name = '', content]: string[]): Reply {
  if (content === undefined) return no(tr`Usage: th check <name> - < ${MANIFEST}`);
  try {
    return { ok: true, text: describeTool(parseTool(name, [{ path: MANIFEST, content }])).join('\n') };
  } catch (e) {
    return no((e as Error).message);
  }
}

interface CallsOptions {
  store: ToolStore;
  runs: Runs;
  authorizer: Authorizer;
  /** A website needs an admin to log in or pass a captcha; paused: already stopped until they have dealt with it. */
  onLogin?: ((tool: string, siteLabel: string, paused: boolean) => void) | undefined;
  pace?: Pace;
}

export class Calls {
  readonly #o: CallsOptions;
  readonly #pace: Pace;

  constructor(o: CallsOptions) {
    this.#o = o;
    this.#pace = o.pace ?? new Pace(o.store);
  }

  async answer(who: Caller, words: string[], files: AttachedFile[] = []): Promise<Reply> {
    const [first = 'list', ...rest] = words;
    const tools = this.#usable(who);
    if (first === 'list') return { ok: true, text: listText(tools) };
    if (first === 'search') return { ok: true, text: searchText(tools, rest) };
    if (first === 'check') return checked(rest);
    const name = first === 'help' ? rest[0] : first;
    const found = tools.find((t) => t.name === name);
    // Tools this group cannot use are described like those that do not exist, so that their existence is not revealed.
    if (!found)
      return no(
        name
          ? tr`There is no tool named ${name}, or this group cannot use it. See th list for the available tools.`
          : tr`Usage: th help <tool>`,
      );
    let t: Tool;
    try {
      t = await this.#o.runs.withUsage(found);
    } catch (e) {
      return no((e as Error).message);
    }
    const [action, ...args] = first === 'help' ? [] : rest;
    if (action === undefined || action === '--help') return { ok: true, text: helpText(t) };
    if (t.cli) {
      try {
        return await this.#call(who, t, this.#command(t, t.cli, rest, files));
      } catch (e) {
        return no(tr`${(e as Error).message}\n\nRun ${t.cli.command} --help to see what is available`);
      }
    }
    const a = Object.hasOwn(t.actions, action) ? t.actions[action] : undefined;
    if (!a) return no(tr`${t.name} has no action named ${action}; available: ${Object.keys(t.actions).join(tr`, `)}`);
    try {
      return await this.#call(who, t, this.#action(t, action, a, parseArgs(a, args, files)));
    } catch (e) {
      return no(`${(e as Error).message}\n\n${actionHelp(t, action)}`);
    }
  }

  /** Those the current turn's group can use: at least one action touches a resource it can read. */
  #usable(who: Caller): Tool[] {
    const { store, authorizer } = this.#o;
    const can = (name: string) => !!authorizer.grounds(who, { system: SYSTEM, name }, 'read');
    return store.list().flatMap(({ tool, off }) => {
      if (off) return [];
      const seen = narrow(tool, can);
      return seen ? [seen] : [];
    });
  }

  #action(t: Tool, name: string, a: Action, args: Args): Ready {
    const ref = refOf(t, a, args);
    const call = callOf(t, name, ref, args);
    const line = `th ${[call.name, ...call.params.map((p) => `--${p.name} ${p.value}`)].join(' ')}`;
    return { name, access: a.access, ref, call, line, shown: args.shown, run: () => this.#o.runs.run(t, name, args) };
  }

  /**
   * Official command lines: the approval request shows the whole command, and changing a single character needs a new
   * request.
   */
  #command(t: Tool, cli: Cli, words: string[], files: AttachedFile[]): Ready {
    const c = readCommand(
      cli,
      t.resources,
      words,
      files.map((f) => f.path),
    );
    const ref = { system: SYSTEM, name: c.resource ? `${t.name}/${c.resource}` : t.name };
    const marks = files.map((f) => [tr`File ${f.path}`, markOf(f)]);
    const params = [
      { name: tr`Command`, value: c.line },
      ...files.map((f) => ({ name: tr`File ${f.path}`, value: previewOf(f, files.length) })),
    ];
    const digest = digestOfCommand([t.name, t.digest, ref.name, ...marks.flat()], words);
    const call = { name: `${t.name} ${c.name}`, params, digest };
    const shown = { [tr`Command`]: c.line, ...Object.fromEntries(marks) };
    const site = words.at(-1) !== '--help' && c.resource ? siteOf(t, c.resource) : undefined;
    const visit = site?.browser && { site: c.resource as string, label: site.label, access: c.access, name: c.name };
    return {
      name: c.name,
      access: c.access,
      ref,
      call,
      line: c.line,
      shown,
      visit,
      run: () => this.#o.runs.exec(t, words, files),
    };
  }

  async #call(who: Caller, t: Tool, r: Ready): Promise<Reply> {
    const lacks = this.#o.runs.missing(t);
    // Check these before asking for permission: a one-time approval must not be wasted on a call that cannot run at
    // all.
    if (lacks.length)
      return no(
        tr`Credentials ${lacks.join(tr`, `)} are not set; ask an admin to set them under "External tools" in the admin console`,
      );
    const login = this.#o.runs.loginProblem(t);
    if (login) return no(tr`${login}; ask an admin to sign in under "External tools" in the admin console`);
    const base: CallRecord = {
      ...{ sessionKey: who.sessionKey, turnId: who.turnId, commander: `${who.commander.channel}:${who.commander.id}` },
      ...{ tool: t.name, action: r.name, resource: `${r.ref.system}/${r.ref.name}`, access: r.access },
      params: Object.fromEntries(Object.entries(r.shown).map(([k, v]) => [k, v.slice(0, MAX_LOGGED)])),
      ...{ outcome: 'denied', reason: '', ms: 0, bytes: 0, keys: '', grantedBy: '', ticket: '' },
    };
    const busy = r.visit && this.#pace.refuse(r.visit);
    if (busy) {
      this.#o.store.record({ ...base, reason: busy });
      return no(busy);
    }
    const v = this.#o.authorizer.authorize({
      ...who,
      need: { kind: 'resource', ref: r.ref, access: r.access, ...(r.access === 'write' ? { action: r.call } : {}) },
      request: r.line.slice(0, 300),
    });
    if (v.decision === 'deny') {
      this.#o.store.record({ ...base, reason: v.reason, ticket: v.ticket ?? '' });
      return no(v.reason);
    }
    return this.#execute(r, {
      ...base,
      ...granted(v.grounds),
      keys: [...Object.values(t.keys), ...(t.login ? [tr`Sign-in`] : [])].join(' '),
    });
  }

  async #execute(ready: Ready, base: CallRecord): Promise<Reply> {
    const started = performance.now();
    const done = (outcome: 'ok' | 'failed', reason: string, bytes: number) =>
      this.#o.store.record({ ...base, outcome, reason, bytes, ms: Math.round(performance.now() - started) });
    try {
      const { visit, run } = ready;
      const r = visit ? await this.#pace.run(visit, run) : await run();
      if (!r) {
        const why = pausedText(visit?.label ?? '');
        this.#o.store.record({ ...base, reason: why });
        return no(why);
      }
      done(r.ok ? 'ok' : 'failed', r.why.slice(0, MAX_LOGGED), r.bytes);
      if (r.login) this.#o.onLogin?.(base.tool, r.login, !!r.blocked);
      return r.blocked ? no(`${r.text}\n\n${pausedText(r.login ?? '')}`) : r;
    } catch (e) {
      const why = tr`The tool could not start: ${(e as Error).message}`;
      done('failed', why, 0);
      return no(why);
    }
  }
}

const granted = (g?: Grounds) => ({ grantedBy: g?.by ?? '', ticket: g?.ticket ?? '' });

/**
 * Keeps only the actions and resources that can be used; undefined if there are none. Both catalog and calls use this,
 * so what can be seen can be used.
 */
export function narrow(t: Tool, can: (resource: string) => boolean): Tool | undefined {
  const resources = t.resources.filter((r) => can(`${t.name}/${r}`));
  const actions = Object.entries(t.actions).filter(([, a]) =>
    byParam(a) === undefined ? can(a.resource ? `${t.name}/${a.resource}` : t.name) : resources.length > 0,
  );
  return actions.length ? { ...t, resources, actions: Object.fromEntries(actions) } : undefined;
}

/**
 * The resource this call touches. A name taken from an argument must be one of those declared; permission is decided
 * separately.
 */
function refOf(t: Tool, a: Action, { shown }: Args): ResourceRef {
  const by = byParam(a);
  if (by === undefined) return { system: SYSTEM, name: a.resource ? `${t.name}/${a.resource}` : t.name };
  const value = shown[by] ?? '';
  if (!t.resources.includes(value)) throw new Error(tr`--${by} must be one of: ${t.resources.join(tr`, `)}`);
  return { system: SYSTEM, name: `${t.name}/${value}` };
}

/**
 * Arguments are listed in the order of the manifest; the digest covers the whole tool, so if the tool changes after
 * approval, a new request is needed.
 */
function callOf(t: Tool, name: string, ref: ResourceRef, { shown, files = {} }: Args): ActionCall {
  const params = Object.keys(t.actions[name]?.input ?? {}).flatMap((k) =>
    shown[k] === undefined ? [] : [{ name: k, value: shown[k] }],
  );
  const parts = [t.name, t.digest, name, ref.name, params.map((p) => [p.name, p.value])];
  const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  const count = Object.keys(files).length;
  const full = params.map((p) => {
    const f = files[p.name];
    return f ? { name: p.name, value: tr`${basename(f.path)}, ${previewOf(f, count)}` } : p;
  });
  return { name: `${t.name} ${name}`, params: full, digest };
}
