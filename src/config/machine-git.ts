// How git is set up on this machine: logins, additionally trusted certificates, proxies for certain hosts. Direct mode
// must match it (D-86).
import { execFile, execFileSync } from 'node:child_process';
import { tr } from '../lang/index.ts';

/**
 * What the git login of this machine needs: settings in the home directory, the SSH agent, certificates. Nobody can
 * type a password, so being asked for one fails right away.
 */
export function machineLogin(): Record<string, string> {
  const names = [
    'HOME',
    'XDG_CONFIG_HOME',
    'SSH_AUTH_SOCK',
    'DBUS_SESSION_BUS_ADDRESS',
    'GIT_SSL_CAINFO',
    'GH_CONFIG_DIR',
  ];
  const kept = names.flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : []));
  return { ...Object.fromEntries(kept), GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };
}

/** Looks up one git setting of this machine; empty if not set. */
function gitConfig(...args: string[]): string[] {
  try {
    const out = execFileSync('git', ['config', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Certificates additionally trusted by this machine: from the environment variables of various tools and from git's
 * settings.
 */
export const machineCerts = (): string[] => [
  ...['SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'GIT_SSL_CAINFO'].flatMap((k) => process.env[k] ?? []),
  ...gitConfig('--get-regexp', '^http\\..*sslcainfo$').map((l) => l.slice(l.indexOf(' ') + 1)),
];

const asked = new Map<string, string | undefined>();
/**
 * Machines where a proxy for a certain host is only in git's settings are common: without proxy variables, go to that
 * host the way git does.
 */
export function machineProxy(host: string): NodeJS.ProcessEnv {
  const { env } = process;
  if (['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'].some((k) => env[k])) return env;
  if (!asked.has(host)) asked.set(host, gitConfig('--get-urlmatch', 'http.proxy', `https://${host}/`)[0]);
  const proxy = asked.get(host);
  return proxy ? { ...env, https_proxy: proxy.replace(/^socks5h:/, 'socks5:') } : env;
}

const TRY_MS = 30_000;
/**
 * Connects to the repository once with the git login of this machine; returns undefined if it can be read, or git's
 * reason if not.
 */
export function tryRepo(url: string): Promise<string | undefined> {
  const env = { ...process.env, ...machineLogin(), GIT_TERMINAL_PROMPT: '0', LANG: 'C.UTF-8' };
  return new Promise((done) => {
    execFile('git', ['ls-remote', '--heads', '--', url], { env, timeout: TRY_MS }, (e, _, said) => {
      const why = said.trim().split('\n').at(-1) || e?.message;
      done(e ? (e.killed ? tr`no response within ${TRY_MS / 1000} seconds` : why) : undefined);
    });
  });
}
