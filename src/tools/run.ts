// Turns a call into a tool process: chooses the program, prepares credentials and environment variables, and masks
// credentials in the result afterwards (INV-01, INV-17).

import type { AttachedFile, ToolOutcome, ToolProcess, ToolRunner } from '../contracts/index.ts';
import { language, tr } from '../lang/index.ts';
import type { Args, Input } from './args.ts';
import { judgeBrowser } from './browser-login.ts';
import { REFUSED } from './builtin/io.ts';
import { BUILTINS, MCP_BRIDGE, platformFiles } from './builtin.ts';
import { programsOf, readCommand } from './cli.ts';
import type { Action, Param, Tool } from './manifest.ts';
import type { Site } from './vendors/builtin.ts';

const MAX_OUTPUT = 10 * 1024 * 1024;
/** How many run at the same time; the rest queue. */
const MAX_RUNNING = 8;
/**
 * Those needing a browser have their own queue and do not take places from other tools: each takes seconds to minutes
 * and about 300 MB of memory per tab, about 2.3 GB for 4 (measured for D-93).
 */
const MAX_TABS = 4;
/** Chrome says the page was just replaced. */
const MOVED = /Inspected target navigated or closed/;
/** How long the list of tools of an MCP service is remembered. */
const LIST_TTL_MS = 60 * 60_000;

/** A site opened by this tool. */
export function siteOf(t: Tool, name: string): Site | undefined {
  const { sites = {} } = BUILTINS[t.use ?? ''] ?? {};
  return t.resources.includes(name) && Object.hasOwn(sites, name) ? sites[name] : undefined;
}

export interface Ran {
  ok: boolean;
  text: string;
  bytes: number;
  why: string;
  /** The website needs an admin to log in or pass a captcha (D-93). */
  login?: string;
  /** Not logged out: the website became suspicious. Stop and do not try again (pace.ts). */
  blocked?: boolean;
}

interface Start {
  argv: string[];
  input: Input;
  env: Record<string, string>;
  attached?: AttachedFile[];
  browser?: string[] | undefined;
}

/** A queue: at most size at the same time, first come, first served. */
class Lane {
  #free: number;
  readonly #waiting: (() => void)[] = [];

  constructor(size: number) {
    this.#free = size;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free--;
    else await new Promise<void>((go) => this.#waiting.push(go));
    try {
      return await work();
    } finally {
      // If someone is waiting, the place goes straight to them, so latecomers cannot jump the queue.
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    }
  }
}

/** Where tokens from signing in come from (D-97); refreshing is done over there. */
export interface LoginTokens {
  /** Why it cannot be used now; undefined if it can. */
  problem(t: Tool): string | undefined;
  /** The current access token. refused: the one the other side just rejected, so a new one is needed. */
  token(t: Tool, refused?: string): Promise<string>;
}

type Outcome = ToolOutcome & { token?: string };

export class Runs {
  readonly #runner: ToolRunner;
  readonly #key: (name: string) => string | undefined;
  readonly #logins: LoginTokens;
  readonly #lists = new Map<string, { at: number; actions: Record<string, Action> }>();
  readonly #others = new Lane(MAX_RUNNING);
  readonly #tabs = new Lane(MAX_TABS);

  constructor(runner: ToolRunner, key: (name: string) => string | undefined, logins: LoginTokens) {
    this.#runner = runner;
    this.#key = key;
    this.#logins = logins;
  }

  /** Why a tool that uses sign-in cannot be used now. */
  loginProblem = (t: Tool): string | undefined => (t.login ? this.#logins.problem(t) : undefined);

  /** Credentials that are declared but were not entered yet. */
  missing = (t: Tool): string[] => Object.values(t.keys).filter((k) => !this.#key(k));

  async run(t: Tool, action: string, { input, shown, files = {} }: Args): Promise<Ran> {
    const vars = Object.entries(shown).map(([k, v]) => [
      `ARG_${k.toUpperCase().replaceAll('-', '_')}`,
      files[k]?.path ?? v,
    ]);
    const own = t.mcp
      ? { argv: ['node', MCP_BRIDGE, 'call'], input: { name: action, args: input } }
      : { argv: [...this.#command(t), action], input };
    const env = t.mcp || t.use ? {} : Object.fromEntries(vars);
    return this.#told(t, await this.#start(t, { ...own, env, attached: Object.values(files) }));
  }

  /** Runs a command of an official command line. */
  async exec(t: Tool, words: string[], attached: AttachedFile[] = []): Promise<Ran> {
    const b = BUILTINS[t.use ?? ''];
    const program = b?.program ? ['node', b.program] : [t.cli?.command as string];
    const [site = ''] = words;
    // Looking up usage does not need a page.
    const { browser, label } = (words.at(-1) !== '--help' && siteOf(t, site)) || {};
    const start = () => this.#start(t, { argv: [...program, ...words], input: {}, env: {}, attached, browser });
    let r = await start();
    // On the first visit some websites redirect once to set a visitor cookie, which interrupts the command (seen with
    // Weibo and Xiaohongshu); the second time they do not.
    if (browser && r.code && MOVED.test(r.out + r.err) && this.#again(t, words, attached, r)) r = await start();
    const told = this.#told(t, r);
    if (!browser) return told;
    return judgeBrowser({
      site,
      ...(label ? { label } : {}),
      words,
      code: r.code ?? 0,
      logins: siteOf(t, site)?.logins ?? [],
      told,
      run: (w) => this.exec(t, w),
    });
  }

  /** Reads can be repeated; writes only if the command had not started, so that nothing is posted twice. */
  #again(t: Tool, words: string[], attached: AttachedFile[], r: ToolOutcome): boolean {
    if ((r.out + r.err).includes('Pre-navigation to')) return true;
    const paths = attached.map((f) => f.path);
    return !!t.cli && readCommand(t.cli, t.resources, words, paths).access === 'read';
  }

  /** Downloads the needed programs in advance. */
  async install(t: Tool): Promise<void> {
    const programs = t.cli && programsOf(t.cli);
    if (programs) await this.#runner.install(programs);
  }

  /** Deletes programs that none of these tools use and that were not used for a long time. */
  tidy(tools: Tool[]) {
    this.#runner.tidy(tools.flatMap((t) => (t.cli && programsOf(t.cli)) ?? []));
  }

  /**
   * Really connects once with the current credential, for "Verify connection"; only takes a step that changes nothing.
   */
  async verify(t: Tool): Promise<Ran> {
    if (t.mcp) {
      const all = (await this.offered(t)).map((o) => o.name);
      // It connects but has none of the tools the team wants: most likely no tools were chosen when the token was
      // created.
      if (!all.some((o) => t.actions[o]))
        throw new Error(tr`This service offers none of the usable tools; it has: ${all.join(tr`, `) || tr`none`}`);
      const text = all.join(tr`, `);
      return { ok: true, text, bytes: 0, why: '' };
    }
    if (!t.check)
      throw new Error(tr`This tool declares no check, so it cannot be verified automatically; try it out in a group`);
    return t.cli ? this.exec(t, t.check) : this.run(t, t.check[0] as string, { input: {}, shown: {} });
  }

  #command = (t: Tool): string[] => (t.use ? ['node', BUILTINS[t.use]?.program as string] : (t.run as string[]));

  /**
   * The access token stopped working early, so try again with a new one: the other side did nothing yet, and writes are
   * not repeated.
   */
  async #start(t: Tool, o: Start): Promise<Outcome> {
    if (!t.login) return this.#once(t, o);
    const token = await this.#logins.token(t);
    const r = await this.#once(t, o, token);
    if (r.code !== REFUSED) return { ...r, token };
    const next = await this.#logins.token(t, token);
    return { ...(await this.#once(t, o, next)), token: next };
  }

  async #once(t: Tool, o: Start, token?: string): Promise<ToolOutcome> {
    const keys = Object.entries(t.keys).map(([k, name]) => [k, this.#key(name) ?? '']);
    const install = t.cli && programsOf(t.cli);
    const platform = t.mcp || t.use;
    const p: ToolProcess = {
      files: t.files,
      ...(o.attached?.length ? { attached: o.attached } : {}),
      argv: o.argv,
      env: {
        ...{ ...t.env, ...Object.fromEntries(keys), ...o.env },
        ...(t.mcp ? { TH_MCP: JSON.stringify(t.mcp) } : {}),
        ...(token ? { TOKEN: token } : {}),
        ...(platform ? { TEAM_HARNESS_LANGUAGE: language } : {}),
      },
      connect: t.connect,
      ...(platform ? { programs: platformFiles() } : {}),
      ...(install ? { install } : {}),
      ...(o.browser ? { browser: { hosts: o.browser } } : {}),
      input: JSON.stringify(o.input),
      timeoutMs: t.timeout * 1000,
      maxOutput: MAX_OUTPUT,
    };
    return (o.browser ? this.#tabs : this.#others).run(() => this.#runner.run(p));
  }

  #told(t: Tool, r: Outcome): Ran {
    const hide = this.#hider(t, r.token);
    const [out, err] = [hide(r.out), hide(r.err)];
    const bytes = Buffer.byteLength(r.out);
    if (r.code === 0) return { ok: true, text: out, bytes, why: '' };
    const why =
      r.stopped === 'timeout'
        ? tr`Ran for more than ${t.timeout} seconds and was stopped`
        : r.stopped === 'output'
          ? tr`The output is larger than ${MAX_OUTPUT / 1024 / 1024} MB and was stopped; narrow it down`
          : tr`The tool failed (exit code ${String(r.code)})`;
    return {
      ok: false,
      text: [why, err.trim(), out.trim()].filter(Boolean).join('\n'),
      bytes,
      why: `${why} ${err}`.trim(),
    };
  }

  /**
   * Masks the credential itself and in the two common encodings. If the program prints it in some other form, it is not
   * recognized.
   */
  #hider(t: Tool, token?: string): (s: string) => string {
    const values = [...Object.values(t.keys).map(this.#key), token].flatMap((raw) => {
      const v = raw?.trim();
      return v && v.length >= 6 ? [v, encodeURIComponent(v), Buffer.from(v).toString('base64')] : [];
    });
    return (s) => values.reduce((all, v) => all.replaceAll(v, '***'), s);
  }

  /**
   * Descriptions and parameters of MCP tools come from the service; the manifest only says which are open and whether
   * they read or write.
   */
  async withUsage(t: Tool): Promise<Tool> {
    if (!t.mcp) return t;
    const known = this.#lists.get(t.digest);
    if (known && Date.now() - known.at < LIST_TTL_MS) return { ...t, actions: known.actions };
    const offered = await this.offered(t);
    const actions = Object.fromEntries(
      Object.entries(t.actions).flatMap(([name, a]) => {
        const o = offered.find((x) => x.name === name);
        // Built-in ones list everything that could be opened, and what the team's plan or settings lack is not shown;
        // in a hand-written manifest it is most likely a misspelled name.
        if (!o && t.use) return [];
        if (!o)
          throw new Error(
            tr`The MCP service of ${t.name} does not offer ${name}; available: ${offered.map((x) => x.name).join(tr`, `)}`,
          );
        const said = a.description || (o.description ?? '').replace(/\s+/g, ' ').slice(0, 300);
        return [[name, { ...a, description: said, input: { ...paramsOf(o.inputSchema), ...a.input } }]];
      }),
    );
    this.#lists.set(t.digest, { at: Date.now(), actions });
    return { ...t, actions };
  }

  /** All tools the MCP service offers now, including those that are not open. */
  async offered(t: Tool): Promise<Offered[]> {
    const r = this.#told(t, await this.#start(t, { argv: ['node', MCP_BRIDGE, 'list'], input: {}, env: {} }));
    if (!r.ok) throw new Error(tr`Cannot read the list of tools of ${t.name}: ${r.text}`);
    return JSON.parse(r.text) as Offered[];
  }
}

export interface Offered {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
}
interface JsonSchema {
  properties?: Record<string, { type?: unknown; description?: string; enum?: unknown[] }>;
  required?: string[];
}

/** Simple types take the value directly; arrays, objects and unclear ones take JSON. */
function paramsOf(s: JsonSchema = {}): Record<string, Param> {
  const type = (t: unknown): Param['type'] =>
    t === 'string' || t === 'number' || t === 'boolean' ? t : t === 'integer' ? 'number' : 'json';
  return Object.fromEntries(
    Object.entries(s.properties ?? {}).map(([k, p]) => {
      const options = p.enum?.every((x) => typeof x === 'string') ? { options: p.enum as string[] } : {};
      const optional = s.required?.includes(k) ? {} : { optional: true };
      const description = (p.description ?? '').replace(/\s+/g, ' ').slice(0, 500);
      return [k, { type: type(p.type), description, ...options, ...optional }];
    }),
  );
}
