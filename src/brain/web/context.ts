// What every page and button gets and what they return. The server is in server.ts, and which address belongs to which
// page is in routes.ts.

import type { FeishuReport } from '../../channels/index.ts';
import {
  type Accounts,
  anyDirect,
  anySandboxed,
  type Branch,
  type Check,
  type Latest,
  type LineSettings,
  type RunSettings,
  readSettings,
  type Settings,
  type Source,
  type Version,
  type Versions,
  writeSettings,
} from '../../config/index.ts';
import type { BackgroundJobs } from '../../contracts/index.ts';
import type { Reachable } from '../../gateway/index.ts';
import { Grants } from '../../policy/index.ts';
import { canonical, readApplied } from '../applied.ts';
import type { OwnLogin } from '../own-login.ts';
import type { Section } from '../prompts/catalog.ts';
import { cliUser, type State } from '../state.ts';
import type { PromptJob } from './console/prompts.ts';
import type { ToolSigning } from './console/tool-login.ts';
import type { Part as Content, Html } from './html.ts';
import type { TriedLine } from './line-step.ts';

/** Waiting for a confirmation on the Feishu side. */
export interface FeishuJob {
  /** Creates a new app, or adds permissions to this one. */
  appId: string | undefined;
  link?: { url: string; until: number };
  problem?: string;
  /** Saved; which page to go to next. */
  done?: string;
  stop: AbortController;
}

/** The settings for direct mode that are not verified yet, only kept in memory. */
export interface DirectDraft extends Pick<Settings, 'agent'> {
  direct: NonNullable<Settings['direct']>;
  /** The account to use is new and not registered yet (D-90). */
  add?: Accounts;
  /**
   * When switching from sandbox mode, the line is recorded here first too; missing means as it is now. password: the
   * ISP password not saved yet.
   */
  line?: { value: LineSettings | undefined; password?: string | undefined };
}

/** Waiting for GitHub to create the App and come back: only accepted if state matches, and valid only once. */
interface GitHubJob {
  state: string;
  host: string;
}

/** How to start and stop the service. The trial web pages replace this with one that installs no service. */
export interface Runner {
  start(dataDir: string): string[];
  stop(): boolean;
  /** Whether it is managed by this: one started by hand in another terminal is not. */
  installed(): boolean;
  /** The one it manages is running now. If missing, installed is used instead. */
  active?(): boolean;
  /** It has given up and will not start by itself, for example because of a wrong configuration. */
  failed?(): boolean;
}

/** An update or rollback is in progress; failed: why it failed, kept until the next action. */
interface ChangeJob {
  title: string;
  steps: string[];
  failed?: string;
  done?: Version;
  stop: AbortController;
}

/**
 * A repair is in progress; done: what was fixed, failed: why it failed; the page says it once and then it is removed.
 */
interface RepairJob {
  step: string;
  done?: string[];
  failed?: string;
}

/**
 * A small local model is being prepared (local-step.ts); done: how much was downloaded, 1 means starting and verifying.
 */
export interface LocalJob {
  done: number;
  failed?: string;
  stop: AbortController;
}

/**
 * What is done automatically once the model and Feishu are set up; failed: where it stopped and why; it does not go on
 * by itself before a retry.
 */
export interface SetupJob {
  running: boolean;
  /** Warnings to show after installing the service. */
  notes?: string[];
  failed?: { at: 'harness' | 'service' | 'group'; why: string };
}

/**
 * Lets a new process take over the pages: of the version now installed, or, with env, the same command again in another
 * environment. good: what to say then.
 */
export type Moved = (good: string, env?: Record<string, string>) => void;

export interface Web {
  state: State;
  runner: Runner;
  /** Looks at and stops background tasks (D-102); only the service starts them. */
  jobs: BackgroundJobs;
  /** Given on the command line and included when the configuration is first stored. */
  fresh: Partial<Pick<Settings, 'agent' | 'line'>>;
  /**
   * API keys or App Secrets that were entered but not verified yet, only kept in memory, so they need not be copied
   * again after correcting something else.
   */
  key?: { vendor: string; value: string } | undefined;
  /** A network line that was just tested but not enabled yet. */
  line?: TriedLine | undefined;
  feishu?: FeishuJob | undefined;
  /**
   * Those of the other bots (D-88), each waiting separately from the above; name: the name entered, groups: the groups
   * to join after adding, said: how joining went.
   */
  bot?:
    | (FeishuJob & { name: string; groups: string[]; joining?: boolean; said?: Pick<Reply, 'good' | 'bad'> })
    | undefined;
  /**
   * The bot that needs an account signed in (empty for the first); written to the configuration only once signed in and
   * verified.
   */
  botRun?: { id: string | undefined; run: RunSettings; add: Accounts } | undefined;
  /**
   * An account being added on the "Model accounts" page, not signed in yet. bots: the selected bots to switch to it,
   * going back there afterwards.
   */
  adding?: { id: string; name: string; bots: string } | undefined;
  /**
   * The website login screens being looked at (D-93): which one and which tab. Several admins can sign in to different
   * websites at the same time.
   */
  screens: Map<string, string>;
  local?: LocalJob | undefined;
  /** What is done automatically during the installation (setup-run.ts). */
  setup?: SetupJob | undefined;
  github?: GitHubJob | undefined;
  /**
   * Settings for direct mode that are filled in but not verified: what is in use stays until they pass (mode-step.ts).
   */
  draft?: DirectDraft | undefined;
  /** Sign-ins waiting for someone to paste the authorization code (D-78, D-92). */
  login?: OwnLogin | undefined;
  /** A sign-in to a tool in progress (D-97), only in memory until confirmed. */
  signing?: ToolSigning | undefined;
  /** A Feishu app that was just checked is not asked again for a few seconds. */
  report?: { at: number; key: string; value: Promise<FeishuReport> } | undefined;
  /**
   * The installed versions and where new ones come from; missing when run directly from source, which cannot be updated
   * in the admin console.
   */
  versions?: Versions;
  source?: Source;
  moved?: Moved;
  /** The pages are being handed over to a process in the other language (language.ts). */
  switching?: boolean;
  /** Uninstalled: the only page there still is (console/uninstall.ts). */
  gone?: Screen;
  /** Ends the process of the web pages; missing in demos. */
  leave?: () => void;
  /** The latest version found last time, or why it could not be found. */
  latest?: { at: number; value: Promise<Latest | Error>; got?: Latest } | undefined;
  /** The branches that could be tried out last time: only installs commits that were listed on the page. */
  branches?: { at: number; value: Promise<Branch[] | Error> } | undefined;
  change?: ChangeJob;
  repair?: RepairJob | undefined;
  /** The problems of this machine that were just checked (repair.ts). */
  computer?: { at: number; sandboxed: boolean; list: Check[] } | undefined;
  /**
   * This action changed settings the service uses, so the answer says whether they are in effect (applying.ts). For
   * credentials outside config.json it has to be set by hand.
   */
  applying?: boolean;
  /** Which repositories the token of each platform can reach. */
  reachable: Map<string, Reachable>;
  /** The captured prompts of each bot (D-84), only kept in memory. */
  prompts: Map<string, PromptJob>;
  /** All text the service writes for the agent; missing when run directly from source. */
  catalog?: Section[] | undefined;
}

/**
 * What came with opening the page: the parameters in the address, what was not filled in correctly last time, and the
 * address of this site as the browser sees it.
 */
export interface Visit {
  q: URLSearchParams;
  keep: Record<string, string>;
  origin: string;
  /** Detail pages: the last part of the address, which one it is. */
  rest?: string;
}

export interface Screen {
  title: string;
  /** What is written at the top of the page; title if missing. The overview puts its conclusion here. */
  heading?: string;
  /** The search page: what was searched for, kept in the search box. */
  asked?: string;
  /** Which page this is; the admin console uses it to find the entry on the left (console/nav.ts). */
  at: string;
  body: Html;
  /** Detail pages of the admin console: which page they were opened from. */
  up?: [href: string, name: string];
  /** A sentence below the title in the admin console. */
  lead?: Content;
  /** The buttons to the right of the title in the admin console. */
  actions?: Html;
  /** The form is submitted to another website (a self-hosted GitHub). */
  formTo?: string;
}

/**
 * After pressing a button: which page to go to (stays if missing) and what to say at the top. keep: what was filled in;
 * never put credentials here.
 */
export interface Reply {
  go?: string;
  good?: string;
  bad?: string;
  keep?: Record<string, string>;
}

/** A small part being waited for; when it is ready, where the whole page goes, with a good or bad sentence there. */
type Fragment = Html | { go: string; good?: string; bad?: string };

export class Form {
  readonly #p: URLSearchParams;
  constructor(body: string) {
    this.#p = new URLSearchParams(body);
  }
  get = (name: string): string => (this.#p.get(name) ?? '').trim();
  all = (name: string): string[] => this.#p.getAll(name);
  /** A copy with some fields replaced or added. */
  with(values: Record<string, string>): Form {
    const p = new URLSearchParams(this.#p);
    for (const [k, v] of Object.entries(values)) p.set(k, v);
    return new Form(p.toString());
  }
  /** What may go back into the page. */
  keep(...names: string[]): Record<string, string> {
    return Object.fromEntries(names.map((n) => [n, this.get(n)]));
  }
}

export type View = (w: Web, v: Visit) => Promise<Screen | undefined> | Screen | undefined;
export type Part = (w: Web, v: Visit) => Promise<Fragment> | Fragment;
/** origin: the address of this site as the browser sees it. */
export type Act = (w: Web, f: Form, origin: string) => Promise<Reply | undefined> | Reply | undefined;

/**
 * Whether there are bots in the sandbox and in direct mode; both can exist (D-88). Without a configuration it counts as
 * sandbox.
 * Only to be used for telling apart the limits and the machine itself, as what the team provides is the same in both
 * (D-86); files using it have to be registered in scripts/governance/modes.ts.
 */
export function hasSandboxed(w: Web): boolean {
  const s = settingsOf(w);
  return !s || anySandboxed(s);
}
export function hasDirect(w: Web): boolean {
  const s = settingsOf(w);
  return !!s && anyDirect(s);
}

/**
 * The web pages have to open even if the configuration is broken: counts as not configured, and "Settings" in the admin
 * console says what is wrong.
 */
export function settingsOf(w: Web): Settings | undefined {
  try {
    return readSettings(w.state.dataDir);
  } catch {
    return undefined;
  }
}

/**
 * Changes some settings and keeps the rest; undefined removes one. The running service switches by itself (D-109); if
 * nothing changed or quiet is set, it does not say whether it has.
 */
export function change(w: Web, patch: { [K in keyof Settings]?: Settings[K] | undefined }, quiet = false) {
  // If it cannot be understood, throws here so the page says what is wrong; saving as if nothing was configured would
  // erase the other settings.
  const saved = readSettings(w.state.dataDir);
  const next = { ...(saved ?? { channel: 'terminal', ...w.fresh }), ...patch } as Settings;
  writeSettings(w.state.dataDir, next);
  if (!quiet && canonical(saved) !== canonical(next)) w.applying = true;
}

/** A few small things kept in the database: which step was skipped, when the model was last verified. */
export function marks({ state: { db } }: Web): Map<string, string> {
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return new Map(
    db
      .prepare('SELECT key, value FROM setup_marks')
      .all()
      .map((r) => [String(r.key), String(r.value)]),
  );
}

export function mark(w: Web, key: string, value: string | undefined) {
  marks(w);
  const { db } = w.state;
  if (value === undefined) db.prepare('DELETE FROM setup_marks WHERE key = ?').run(key);
  else db.prepare('INSERT OR REPLACE INTO setup_marks (key, value) VALUES (?, ?)').run(key, value);
}

export const grantsOf = (w: Web) => new Grants(w.state.db, cliUser());

/** There are changes that are not in effect yet: being applied, failed, or needing a restart. */
export const unapplied = (w: Web): boolean => !['ok', 'off'].includes(readApplied(w.state).state);
