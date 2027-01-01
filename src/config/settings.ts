// The settings of the service: <data directory>/config.json. Written by init and editable by hand; a running service
// picks up changes by itself (D-109).
// Only holds what anyone may see: credentials are in secrets.json (secrets.ts), and who has which permissions is in the
// database (D-57).
import { isIP } from 'node:net';
import { join } from 'node:path';
import { language, tr } from '../lang/index.ts';
import { type Accounts, accountsSettings, checkAccount, oldStyle, upgraded } from './accounts.ts';
import { type BotSettings, botsSettings, type FeishuSettings, feishuSettings } from './bot-settings.ts';
import { readPrivateJson, writePrivateJson } from './files.ts';
import { type LineSettings, lineSettings } from './line-settings.ts';
import { LOCAL_HARNESS } from './projects.ts';
import { type RunSettings, runSettings } from './run-settings.ts';
import { carryStrange, httpUrl, only, type Shape, section, strangeIn } from './shape.ts';
import { timezoneIn } from './timezone.ts';

/** agent, model, direct and useLine at the top level belong to the first bot. */
export interface Settings extends RunSettings {
  channel: 'terminal' | 'feishu';
  /** The language of messages and pages (D-123). Written the first time; older files without it are Chinese. */
  language?: 'en' | 'zh';
  /** The IANA name of the time zone of the whole service; if not given, that of this machine (D-129). */
  timezone?: string;
  /** The registered accounts by id; a bot only says which one it uses (D-90). */
  accounts?: Accounts;
  feishu?: FeishuSettings;
  /** The bots besides the one above, each with its own agent and model, in the sandbox or direct (D-88). */
  bots?: BotSettings[];
  /**
   * The git address of the Harness repository, team-harness://harness if kept on this machine (D-87); without it there
   * are neither notes nor team rules.
   */
  harness?: string;
  /**
   * Which network line the agents' model requests use, shared by all bots; if not given they go out directly as usual
   * (D-77).
   */
  line?: LineSettings;
  /** Where members' computers connect to (D-85); if not given, no port is opened. */
  computers?: ListenSettings;
  /** Where the task page opens (D-96, D-98); if not given, no port is opened. */
  taskPage?: ListenSettings;
}

export interface ListenSettings {
  /** The internal address of this machine. The module using it checks at start whether it really is internal. */
  listen: string;
  /** For connecting computers, pairing uses the next port as well. */
  port: number;
}
export const COMPUTER_PORT = 7443;
/** Avoids the two above and commonly used ones such as 8443. */
export const TASK_PAGE_PORT = 7445;

export const settingsFile = (dataDir: string) => join(dataDir, 'config.json');

function listenSettings(value: unknown, name: string, usual: number): ListenSettings {
  const { listen, port = usual } = section(value, name, ['listen', 'port']);
  if (typeof listen !== 'string' || !isIP(listen))
    throw new Error(tr`${name}.listen must be the internal IP address of this server.`);
  if (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65_534)
    throw new Error(tr`${name}.port must be an integer from 1024 to 65534.`);
  return { listen, port: port as number };
}

/** Checks settings and throws what is wrong. Unknown fields are not an error, see unknownSettings. */
export const parseSettings = (raw: Shape): Settings => settingsIn(upgraded(raw));

const KNOWN =
  'agent model direct useLine accounts channel language timezone feishu bots harness line computers taskPage'.split(
    ' ',
  );

function languageIn(value: unknown): Pick<Settings, 'language'> {
  if (value === undefined) return {};
  if (value !== 'en' && value !== 'zh') throw new Error(tr`language must be en or zh.`);
  return { language: value };
}

function settingsIn(value: Shape): Settings {
  only(value, KNOWN);
  const { channel = 'terminal' } = value;
  if (channel !== 'terminal' && channel !== 'feishu') throw new Error(tr`channel must be terminal or feishu.`);
  const s: Settings = { ...runSettings(value), channel, ...languageIn(value.language), ...timezoneIn(value.timezone) };
  if (value.feishu !== undefined) s.feishu = feishuSettings(value.feishu);
  if (channel === 'feishu' && !s.feishu) throw new Error(tr`feishu.appId is required when channel is feishu.`);
  if (value.bots !== undefined) {
    const bots = botsSettings(value.bots, channel === 'feishu' ? s.feishu : undefined);
    if (bots.length) s.bots = bots;
  }
  if (value.accounts !== undefined) s.accounts = accountsSettings(value.accounts);
  for (const run of [s, ...(s.bots ?? [])]) checkAccount(s.accounts ?? {}, run);
  if (value.harness !== undefined) {
    s.harness = value.harness === LOCAL_HARNESS ? LOCAL_HARNESS : httpUrl(value.harness, 'harness');
  }
  if (value.line !== undefined) s.line = lineSettings(value.line);
  if (value.computers !== undefined) s.computers = listenSettings(value.computers, 'computers', COMPUTER_PORT);
  if (value.taskPage !== undefined) s.taskPage = listenSettings(value.taskPage, 'taskPage', TASK_PAGE_PORT);
  return s;
}

interface Saved {
  /** How the file is written, and how it looks in the current form. */
  raw: Shape;
  value: Shape;
  settings: Settings;
}

function savedIn(dataDir: string): Saved | undefined {
  const file = settingsFile(dataDir);
  const raw = readPrivateJson(file);
  if (!raw) return undefined;
  const value = upgraded(raw);
  try {
    return { raw, value, settings: settingsIn(value) };
  } catch (e) {
    throw new Error(tr`The settings file ${file} is wrong: ${(e as Error).message}`);
  }
}

/** Returns undefined if nothing was set up yet. */
export const readSettings = (dataDir: string): Settings | undefined => savedIn(dataDir)?.settings;

/** Fields in the settings this version does not know, which therefore have no effect. */
export const unknownSettings = (dataDir: string): string[] => strangeIn(savedIn(dataDir)?.value);

/**
 * The copy from before accounts were introduced (D-90). Older versions cannot read the new form, so a rollback puts it
 * back; the names of credentials did not change and still work.
 */
const beforeAccounts = (dataDir: string) => join(dataDir, 'config.before-accounts.json');

/** Whether two bots are the same is decided by their Feishu app. */
const sameBot = (a: unknown, b: unknown) =>
  (a as Partial<BotSettings>)?.feishu?.appId === (b as Partial<BotSettings>)?.feishu?.appId;

/**
 * Throws if the existing file cannot be understood instead of overwriting it, since it has other settings. Unknown
 * fields are kept as they are.
 */
export function writeSettings(dataDir: string, s: Settings) {
  const old = savedIn(dataDir);
  const next = parseSettings({ ...(old ? {} : { language }), ...s } as unknown as Shape);
  if (old && oldStyle(old.raw)) writePrivateJson(beforeAccounts(dataDir), old.raw);
  writePrivateJson(settingsFile(dataDir), carryStrange(old?.value, next, sameBot));
}
