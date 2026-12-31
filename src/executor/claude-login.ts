// The separate copy of Claude Code in direct mode (D-78): signing in, login status, signing out, and running it
// directly. All of it is done by the official program, which stores and refreshes the credentials; nothing here reads
// or stores them or sends login requests.
import { execFile, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { tr } from '../lang/index.ts';
import { type LoginOptions, type LoginWay, type SignedIn, startLogin } from './login.ts';
import { bundledClaude, lineArgs } from './programs.ts';
import { ownClaudeEnv } from './turn-env.ts';

function setup({ home, program, proxy }: LoginOptions) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  return { program: program ?? bundledClaude(), home, env: ownClaudeEnv(home, proxy), line: lineArgs(proxy) };
}

/**
 * Runs a short `claude auth` command and returns its output. It runs in its own directory, so that settings of other
 * projects in the current directory do not matter.
 */
async function auth(o: LoginOptions, args: string[]): Promise<string> {
  const { program, home, env, line } = setup(o);
  try {
    const run = promisify(execFile)(program, [...line.args, 'auth', ...args], { cwd: home, env, timeout: 30_000 });
    return (await run).stdout;
  } finally {
    line.remove();
  }
}

const some = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** Which account is signed in now; undefined if none. */
async function account(o: LoginOptions): Promise<SignedIn | undefined> {
  let said: string;
  try {
    said = await auth(o, ['status', '--json']);
  } catch (e) {
    // The exit code is 1 when not signed in, but it still prints JSON.
    said = (e as { stdout?: string }).stdout ?? '';
    if (!said.trim()) throw new Error(tr`Cannot read the Claude sign-in status: ${(e as Error).message.slice(0, 300)}`);
  }
  const s = JSON.parse(said) as Record<string, unknown>;
  if (s.loggedIn !== true || s.authMethod !== 'claude.ai') return undefined;
  const [email, organization, plan] = [some(s.email), some(s.orgName), some(s.subscriptionType)];
  const expires = typeof s.loginExpiresAt === 'string' ? new Date(s.loginExpiresAt) : undefined;
  return {
    ...(email ? { email } : {}),
    ...(organization ? { organization } : {}),
    ...(plan ? { plan } : {}),
    ...(expires && !Number.isNaN(expires.getTime()) ? { expires } : {}),
  };
}

/** Runs this copy directly in the terminal and returns the exit code. */
export function runOwnClaude(o: LoginOptions, args: string[]): Promise<number> {
  const { program, env, line } = setup(o);
  const child = spawn(program, [...line.args, ...args], { env, stdio: 'inherit' });
  // It handles Ctrl-C itself.
  const ignore = () => {};
  process.on('SIGINT', ignore);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  }).finally(() => {
    process.off('SIGINT', ignore);
    line.remove();
  }) as Promise<number>;
}

/** Only accepts Claude's official authorization page; other URLs in the output are not offered for clicking. */
export const isLink = ({ hostname, pathname }: URL) =>
  /(^|\.)(claude\.(ai|com)|anthropic\.com)$/.test(hostname) && pathname.endsWith('/oauth/authorize');

export const claudeLogin: LoginWay = {
  account,
  async logout(o) {
    await auth(o, ['logout']);
  },
  start(o) {
    const { program, home, env, line } = setup(o);
    return startLogin({
      ...{ name: 'Claude', command: program, args: [...line.args, 'auth', 'login', '--claudeai'], cwd: home, env },
      ...{ link: isLink, cleanup: line.remove },
    });
  },
};
