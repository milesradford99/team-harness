// Environment variables of the agent in direct mode (D-86): added to the machine's own, taking nothing away. Once a
// system is connected, requests go through the service's splitter, which swaps in the team's credentials. Where the
// machine has no login, a placeholder is given, since command line tools will not send requests without one.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { TurnRequest } from '../contracts/index.ts';
import type { Direct } from './agent.ts';
import type { SessionPaths } from './session-dir.ts';
import { CA_VARS } from './team-scripts.ts';
import { GH_PLACEHOLDER, gitIdentity, LARK_PLACEHOLDER, lineEnv, proxyEnv } from './turn-env.ts';

/** The variables that send all of the agent's requests through the splitter; empty if that is not needed. */
export function directProxy({ team, line }: Direct, turnId: number): Record<string, string> {
  if (line) return lineEnv(team.proxy(turnId));
  return team.hosts().length ? proxyEnv(team.proxy(turnId)) : {};
}

/** Hosts gh is signed in to on this machine. */
function ghHosts(env: Record<string, string>): string[] {
  const dir = env.GH_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'gh');
  try {
    return [...readFileSync(join(dir, 'hosts.yml'), 'utf8').matchAll(/^([\w.-]+):/gm)].map((m) => m[1] as string);
  } catch {
    return [];
  }
}

/** Only command line tools without a login on this machine get a placeholder; the others are left alone. */
function placeholders(env: Record<string, string>): Record<string, string> {
  const hosts = ghHosts(env);
  const github = env.GH_TOKEN || env.GITHUB_TOKEN || hosts.includes('github.com');
  const enterprise = env.GH_ENTERPRISE_TOKEN || env.GITHUB_ENTERPRISE_TOKEN || hosts.some((h) => h !== 'github.com');
  const lark = Object.keys(env).some((k) => k.startsWith('LARKSUITE_CLI_')) || existsSync(join(homedir(), '.lark-cli'));
  const { GH_TOKEN, GH_ENTERPRISE_TOKEN } = GH_PLACEHOLDER;
  return {
    ...(github ? {} : { GH_TOKEN }),
    ...(enterprise ? {} : { GH_ENTERPRISE_TOKEN }),
    ...(lark ? {} : LARK_PLACEHOLDER),
  };
}

/**
 * A proxy set for these hosts in the machine's git configuration overrides the environment variables, so override it
 * again with command-level settings.
 */
function gitProxy(env: Record<string, string>, hosts: string[], proxy: string): Record<string, string> {
  const from = Number(env.GIT_CONFIG_COUNT) || 0;
  const pairs = hosts.flatMap((h, i) => [
    [`GIT_CONFIG_KEY_${from + i}`, `http.https://${h}/.proxy`],
    [`GIT_CONFIG_VALUE_${from + i}`, proxy],
  ]);
  return { ...Object.fromEntries(pairs), GIT_CONFIG_COUNT: String(from + hosts.length) };
}

/** Whether git on this machine knows who the committer is. */
function knowsAuthor(cwd: string): boolean {
  if (process.env.GIT_AUTHOR_EMAIL || process.env.EMAIL) return true;
  try {
    return !!execFileSync('git', ['config', 'user.email'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).length;
  } catch {
    return false;
  }
}

/** base: the machine's environment; for a separate login, the driver removes variables meant for the other one. */
export function directEnv(
  direct: Direct,
  req: TurnRequest,
  p: SessionPaths,
  base: Record<string, string>,
): Record<string, string> {
  const { team } = direct;
  const env = { ...base, ...directProxy(direct, req.turnId) };
  const [hosts, proxy] = [team.hosts(), team.proxy(req.turnId)];
  return {
    ...env,
    PATH: [p.bin, env.PATH].filter(Boolean).join(delimiter),
    TH_PROXY: proxy,
    ...(knowsAuthor(p.ws) ? {} : gitIdentity(req.commander)),
    ...(hosts.length
      ? {
          ...Object.fromEntries(CA_VARS.map((k) => [k, team.trust])),
          ...gitProxy(env, hosts, proxy),
          ...placeholders(env),
        }
      : {}),
  };
}
