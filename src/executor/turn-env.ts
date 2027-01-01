// Environment variables of the agent process during a turn. In the sandbox there are only placeholders and no real
// credentials (INV-01), and the git author is the requester of the turn; direct mode uses the service's own environment
// (D-63), with the additions in direct-env.ts.
import { readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Identity } from '../contracts/index.ts';
import type { Sandboxed } from './agent.ts';
import { claudeWindow } from './context-window.ts';
import type { SessionPaths } from './session-dir.ts';
import { toolPath } from './toolchains.ts';

/** The gateway or the relay injects the real key into the request headers (INV-01). */
export const PLACEHOLDER = 'placeholder-not-a-secret';

/**
 * gh sends no requests without a token. The gateway injects the real one here too and removes the one the client sends
 * (gateway.md).
 */
export const GH_PLACEHOLDER = { GH_TOKEN: PLACEHOLDER, GH_ENTERPRISE_TOKEN: PLACEHOLDER };
/**
 * The same goes for lark-cli, Feishu's official command line: it sends requests as the app, and the gateway swaps in
 * the token (D-79).
 */
export const LARK_PLACEHOLDER = {
  LARKSUITE_CLI_APP_ID: 'cli_placeholder',
  LARKSUITE_CLI_TENANT_ACCESS_TOKEN: PLACEHOLDER,
  LARKSUITE_CLI_BRAND: 'feishu',
  LARKSUITE_CLI_DEFAULT_AS: 'bot',
};

/**
 * The git author is the requester of the turn. No email addresses are registered (D-60), so it is a placeholder,
 * `<id>@<channel>.team-harness.invalid`, just so that git commit works (without a git identity in the sandbox it fails
 * with "Please tell me who you are").
 */
export function gitIdentity(c: Identity): Record<string, string> {
  const local = `${c.id}`.replace(/[^\w.+-]/g, '_') || 'unknown';
  const domain = `${c.channel}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase() || 'unknown';
  const name = c.name.replace(/[<>\n]/g, '').trim() || local;
  const email = `${local}@${domain}.team-harness.invalid`;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/** What every agent in the sandbox has. */
export function sandboxEnv(p: SessionPaths, commander: Identity): Record<string, string> {
  return {
    ...gitIdentity(commander),
    // If the upstream uses a company CA, srt in the runner needs it to verify the upstream certificate, and adds it to
    // the trust bundle in the sandbox. It is only a file path, not a secret.
    ...(process.env.NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS } : {}),
    PATH: [p.bin, ...toolPath()].join(delimiter),
    LANG: process.env.LANG ?? 'C.UTF-8',
    ...(process.env.TZ ? { TZ: process.env.TZ } : {}),
    HOME: p.home,
    // It is the runner's TMPDIR too: srt puts the proxy's bridge socket and the CA trust bundle here, and the sandbox
    // has to see them, so it cannot be /tmp (executor.md).
    TMPDIR: p.tmp,
    // srt sets TMPDIR in the sandbox from this; without it, it would be /tmp/claude.
    CLAUDE_CODE_TMPDIR: p.tmp,
    ...GH_PLACEHOLDER,
    GIT_TERMINAL_PROMPT: '0',
    ...LARK_PLACEHOLDER,
  };
}

/**
 * For projects without a remote, the repository has `team-harness://<name>`; the port it is served on changes with
 * every start, so git's own rewrite rules replace it (D-87). Added after existing ones, since a machine in direct mode
 * may configure git this way too.
 */
export function projectEnv(env: Record<string, string | undefined>, url: string | undefined): Record<string, string> {
  if (!url) return {};
  const from = Number(env.GIT_CONFIG_COUNT) || 0;
  // A machine in direct mode may have a proxy set, and local addresses must not go through it; in the sandbox,
  // everything has to go through the gateway's proxy.
  const direct = new URL(url).hostname === '127.0.0.1';
  const config = [[`url.${url}.insteadOf`, 'team-harness://'], ...(direct ? [[`http.${url}.proxy`, '']] : [])];
  return Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(from + config.length)],
    ...config.flatMap(([k, v], i) => [
      [`GIT_CONFIG_KEY_${from + i}`, k],
      [`GIT_CONFIG_VALUE_${from + i}`, v],
    ]),
  ]);
}

export function claudeEnv(o: Sandboxed, p: SessionPaths, commander: Identity): Record<string, string> {
  return {
    ...sandboxEnv(p, commander),
    CLAUDE_CONFIG_DIR: p.config,
    ANTHROPIC_BASE_URL: o.modelUrl,
    ANTHROPIC_API_KEY: PLACEHOLDER,
    ANTHROPIC_DEFAULT_OPUS_MODEL: o.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: o.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: o.model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: o.model,
    CLAUDE_CODE_SUBAGENT_MODEL: o.model,
    ...claudeWindow(o.model, o.context),
    ...CLAUDE_NO_TELEMETRY,
  };
}

/**
 * In direct mode the agent reaches the network through the service's splitter (D-77, D-86). Both upper and lower case
 * are set, so that earlier settings do not get in.
 */
export function proxyEnv(proxy: string): Record<string, string> {
  const vars = { https_proxy: proxy, http_proxy: proxy, all_proxy: '', no_proxy: 'localhost,127.0.0.1,::1' };
  const all = Object.entries(vars).flatMap(([k, v]) => [
    [k, v],
    [k.toUpperCase(), v],
  ]);
  return Object.fromEntries(all);
}

/**
 * With a network line on, an automatic update would download over a hundred MB, so spare the line that traffic; started
 * in a terminal, it updates as usual.
 */
export const lineEnv = (proxy: string): Record<string, string> => ({
  ...proxyEnv(proxy),
  DISABLE_AUTOUPDATER: '1',
  AGY_CLI_DISABLE_AUTO_UPDATE: '1',
});

/**
 * Turns off Claude Code's telemetry, error reports, satisfaction survey, feedback, automatic updates and other traffic
 * that is not needed.
 * https://code.claude.com/docs/en/data-usage
 */
export const CLAUDE_NO_TELEMETRY: Record<string, string> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
  DISABLE_FEEDBACK_COMMAND: '1',
  DISABLE_BUG_COMMAND: '1',
};

/**
 * Only for asking how much of the plan is used: the first one is the main switch and would block that request too. An
 * empty value also overrides one set on the machine; everything else stays off.
 */
export const CLAUDE_ASKS_PLAN: Record<string, string> = {
  ...CLAUDE_NO_TELEMETRY,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '',
};

/** Variables that point to this machine's graphical desktop. */
const DESKTOP = [
  ...['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DESKTOP_SESSION', 'GNOME_SETUP_DISPLAY'],
  ...['GNOME_DESKTOP_SESSION_ID', 'KDE_FULL_SESSION', 'MATE_DESKTOP_SESSION_ID', 'LXQT_SESSION_CONFIG'],
];

/**
 * Leaves this machine's graphical desktop by changing env directly: the service and programs it starts should not open
 * windows on someone else's screen (D-99). keep names those to leave in. Removing the variables is not enough: xdg-open
 * also recognizes GNOME from the session bus, still opens windows and ignores BROWSER. It only stops looking when told
 * that this is a "generic" desktop.
 */
export function leaveDesktop<E extends Record<string, string | undefined>>(env: E, keep: string[] = []): E {
  for (const k of DESKTOP) if (!keep.includes(k)) delete env[k];
  if (!keep.includes('XDG_CURRENT_DESKTOP')) Object.assign(env, { XDG_CURRENT_DESKTOP: 'X-Generic' });
  return env;
}

export const machineEnv = (proxy?: string): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
  ...(proxy ? lineEnv(proxy) : {}),
});

/**
 * A separately signed-in Claude Code in direct mode (D-78): none of the variables the machine has for the other one are
 * passed on. An API key or token would override the login, and an address pointing elsewhere would send the login's
 * credentials there. ANTHROPIC_CONFIG_DIR is another place where logins are stored, so keep it apart too.
 */
export function ownClaudeEnv(home: string, proxy?: string): Record<string, string> {
  const kept = Object.entries(machineEnv(proxy)).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_|CLAUDECODE$)/.test(k));
  return {
    ...Object.fromEntries(kept),
    CLAUDE_CONFIG_DIR: home,
    ANTHROPIC_CONFIG_DIR: join(home, 'anthropic'),
    ...CLAUDE_NO_TELEMETRY,
  };
}

/**
 * A separately signed-in Antigravity (D-92): none of the variables the machine has for the other one are passed on,
 * since they would change the login or the model address. The login has to be stored in a file in its own directory: by
 * default it goes into the system keychain, which has only one place for it, and would overwrite the machine's own or
 * another account's. The variable is not in the official docs but works in 1.6.4; after signing in, the file is checked
 * for (antigravity-login.ts).
 */
export function ownAntigravityEnv(proxy?: string): Record<string, string> {
  const other = /^(AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_(GEMINI_|GENAI_|API_KEY$))/;
  const kept = Object.entries(machineEnv(proxy)).filter(([k]) => !other.test(k));
  return {
    ...Object.fromEntries(kept),
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    AGY_CLI_DISABLE_AUTO_UPDATE: '1',
  };
}

const OFFICIAL = 'https://api.anthropic.com';

/**
 * The working directory's own .claude/settings.json can also set environment variables, and those override the ones
 * above (tested): with a key there this login would not be used, and with an address the login's credentials would be
 * sent there. So these are passed once more through settings, which come before project settings. For the address only
 * this copy's own settings count; without one it is the official address.
 */
export function ownClaudeSettings(home: string): Record<string, string> {
  let url: unknown;
  try {
    url = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')).env?.ANTHROPIC_BASE_URL;
  } catch {}
  return {
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_BASE_URL: typeof url === 'string' && url ? url : OFFICIAL,
  };
}
