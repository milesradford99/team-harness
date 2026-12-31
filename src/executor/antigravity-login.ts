// A separately signed-in Google account (D-92): runs the official `agy acp --login`, shows the login status, signs out.
// agy stores and refreshes the credentials.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import { antigravityArgs, isLoggedOut, needModels, openSession, withAntigravity } from './antigravity-cli.ts';
import { type LoginWay, startLogin } from './login.ts';
import { needProgram } from './programs.ts';
import { ownAntigravityEnv } from './turn-env.ts';

/**
 * The official program only says which account it is once, right after signing in, and cannot be asked later, so it is
 * written down. There are no credentials in it.
 */
const whoFile = (home: string) => join(home, 'account.json');
/** The file the official program keeps its credentials in. Only checked for existence, never read. */
const tokenFile = (home: string) => join(home, 'antigravity-cli', 'antigravity-oauth-token');

function emailIn(home: string): string | undefined {
  try {
    const { email } = JSON.parse(readFileSync(whoFile(home), 'utf8'));
    return typeof email === 'string' ? email : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Unless told to store them in a file, it may use the system's keychain, where they mix with the machine's own and other
 * accounts. This relies on an undocumented variable of the official program (turn-env.ts), so after signing in, check
 * that they really are in our own directory.
 */
export function remember(home: string, output: string) {
  if (!existsSync(tokenFile(home))) {
    throw new Error(
      tr`The login was not saved in the account's own directory, so it cannot be kept apart from the machine's own login. This version of agy may not be supported`,
    );
  }
  const email = /logged in as (\S+@[\w.-]*\w)/i.exec(output)?.[1];
  if (email) writeFileSync(whoFile(home), JSON.stringify({ email }), { mode: 0o600 });
}

export const antigravityLogin: LoginWay = {
  async start({ home, proxy, program }) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    return startLogin({
      ...{
        name: 'Google',
        command: program ?? needProgram('antigravity'),
        args: [...antigravityArgs(home), '--login'],
      },
      ...{ cwd: home, env: ownAntigravityEnv(proxy) },
      link: ({ hostname, pathname }) => hostname === 'accounts.google.com' && pathname.includes('/oauth2/'),
      done: (output) => remember(home, output),
    });
  },

  async account({ home, ...o }) {
    if (!existsSync(tokenFile(home))) return undefined;
    try {
      const s = await withAntigravity({ home, ...o }, async (acp, cwd) => openSession(acp, { cwd, mcpServers: [] }));
      needModels(s);
      const [email, plan] = [emailIn(home), s._meta?.antigravity?.tier?.name];
      return { ...(email ? { email } : {}), ...(plan ? { plan } : {}) };
    } catch (e) {
      if (isLoggedOut(e)) return undefined;
      throw new Error(tr`Cannot read the Google sign-in status: ${(e as Error).message}`);
    }
  },

  async logout({ home, ...o }) {
    if (existsSync(tokenFile(home))) await withAntigravity({ home, ...o }, (acp) => acp.call('logout'));
    rmSync(whoFile(home), { force: true });
  },
};
