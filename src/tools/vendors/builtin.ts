// How a built-in vendor is declared (D-79): in addition to the common description, which program it uses, which
// commands read, and which addresses it connects to.
import { fileURLToPath } from 'node:url';
import type { Connector, ConnectorField } from '../../contracts/index.ts';
import type { Cli } from '../cli.ts';
import type { Action } from '../manifest.ts';

/** where: which part of the manifest it goes to, env, keys or connect, and under which name. */
export interface BuiltinField extends ConnectorField {
  where: 'env' | 'keys' | 'connect';
}

/**
 * One of many websites handled by one command line: what it is called, which addresses it connects to, and what runs to
 * verify the connection.
 */
export interface Site {
  label: string;
  hosts: string[];
  check: string[];
  /** Opened in the browser (D-93): which websites it may visit, including subdomains. */
  browser?: string[];
  /**
   * Where an admin logs in or passes captchas in the admin console; a website may have two such places with separate
   * logins.
   */
  logins?: Login[];
}

export interface Login {
  /** Only given if it differs from the site's name. */
  label?: string;
  url: string;
  /** The command that shows whether someone is logged in, read-only. */
  check: string[];
  /**
   * Only for these subcommands; if not given, this is the default login of the website and all other commands are
   * checked with it.
   */
  commands?: string[];
}

interface Declared extends Connector {
  /**
   * The name, description and resources filled in when adding it; missing for kinds of which there are usually several
   * (databases).
   */
  start?: { name: string; description: string; resources?: string };
  /** A program written by the platform; without it the official command line runs directly. */
  program?: string;
  /** Switches of the official command line itself, such as not checking for updates. */
  env?: Record<string, string>;
  actions?: Record<string, Action>;
  fields: BuiltinField[];
  /**
   * Text can be pasted instead of filling in each item: splits it into the values of the fields and throws if it is not
   * recognized. name is the default name of this tool.
   */
  paste?: { label: string; example: string; read(text: string): Record<string, string>; name: string };
  /** What goes into resources; missing if not needed. */
  resources?: { label: string; example: string };
  /** If not given, these addresses are used. */
  connect?: Record<string, string>;
  /** Only connects to the addresses of the opened resources and only has their commands; keys are resource names. */
  sites?: Record<string, Site>;
  /** How many seconds a run may take at most; the manifest can give more. */
  timeout?: number;
  /** Only for official command lines, in which case actions is empty. */
  cli?: Cli;
  /**
   * The action or command run by "Verify connection", read-only. Not given for MCP services, whose list of tools is
   * read instead. With sites, the first open site's own is used.
   */
  check?: string[];
  /** Connects to the vendor's MCP service; the credential is TOKEN. */
  mcp?: { url: string };
  /** Signing in (D-97): after how many days at most to sign in again, and how to find out who signed in. */
  signIn?: { days?: number; who?: { action: string; read: (text: string) => string | undefined } };
}

export interface Builtin extends Declared {
  actions: Record<string, Action>;
  /** Must be in the manifest. */
  needs: Record<BuiltinField['where'], string[]>;
}

export const program = (url: string) => fileURLToPath(new URL(url, import.meta.url));

export function builtin(d: Declared): Builtin {
  const of = (where: BuiltinField['where']) =>
    d.fields.filter((f) => f.where === where && !f.optional).map((f) => f.name);
  const fields = d.fields.map((f) => (f.where === 'keys' ? { ...f, secret: true } : f));
  return {
    ...d,
    fields,
    actions: d.actions ?? {},
    needs: { env: of('env'), keys: of('keys'), connect: of('connect') },
  };
}

type Download = NonNullable<Cli['download']>;
/** Short form when there is one archive per platform. */
export const packed = (url: (platform: string) => string, all: [keyof Download, string, string][], bin?: string) =>
  Object.fromEntries(
    all.map(([on, name, sha256]) => [on, [{ url: url(name), sha256, ...(bin ? { bin } : {}) }]]),
  ) as Download;
