// What signing in to a separate account has in common for all agents (D-78, D-90, D-92): the official program gives a
// login link, the person authorizes in a browser, and the code is passed back to it. The official program stores and
// refreshes the credentials; nothing here reads or stores them or sends login requests. How each program is started is
// in claude-login.ts and antigravity-login.ts.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { tr } from '../lang/index.ts';
import { leaveDesktop } from './turn-env.ts';

/** The directory of an account, with its settings, transcripts and login. */
export const accountHome = (dataDir: string, account: string) => join(dataDir, account);

export interface SignedIn {
  email?: string;
  organization?: string;
  /** Such as pro, max or team. */
  plan?: string;
  /** When the login expires; missing if unknown. */
  expires?: Date;
}

export interface LoginOptions {
  /** The directory of this account, see accountHome. */
  home: string;
  /** The service's splitter, when a network line is on (D-77). */
  proxy?: string;
  /** Replaced with a fake program in tests. */
  program?: string;
}

export interface PendingLogin {
  /** The login link to open in a browser. */
  url: string;
  /** The login process is still waiting for the code. */
  readonly waiting: boolean;
  /**
   * Passes the code and waits for the login to finish. Throws if the code is wrong; the previous login is not affected.
   */
  finish(code: string): Promise<void>;
  cancel(): void;
  /** The login process has ended, successfully or not. */
  ended: Promise<unknown>;
}

/** How one agent signs in. */
export interface LoginWay {
  start(o: LoginOptions): Promise<PendingLogin>;
  /** Who is signed in now; undefined if nobody. */
  account(o: LoginOptions): Promise<SignedIn | undefined>;
  /** Signs out; settings and transcripts are kept. */
  logout(o: LoginOptions): Promise<void>;
}

/** How long to wait for the link, and for the result after passing the code. */
const LINK_MS = 30_000;
const CODE_MS = 60_000;
/** If nobody uses the link for this long, end the login process. */
const IDLE_MS = 10 * 60_000;
const MAX_CODE = 2048;

/**
 * The link is only complete when followed by whitespace, since output may break off in the middle. Started from a
 * terminal such as iTerm2 or Ghostty, the official program may write a terminal hyperlink even if the output is not a
 * terminal: once in the control sequence and once as text. So remove control sequences first and keep only the text.
 */
export function findLink(output: string, is: (link: URL) => boolean): string | undefined {
  return [...stripVTControlCharacters(output).matchAll(/(https:\/\/\S+)\s/g)]
    .map((m) => m[1] as string)
    .find((link) => URL.canParse(link) && is(new URL(link)));
}

/**
 * The last thing the official program says is the reason: Claude Code writes it to stderr, agy to stdout. A line with a
 * link is not it.
 */
const reason = (...said: string[]) => {
  const last = said.map((s) => stripVTControlCharacters(s).trim().split('\n').at(-1) ?? '');
  return last.find((l) => l && !l.includes('https://'))?.slice(0, 300) ?? tr`the sign-in program exited unexpectedly`;
};

interface LoginProgram {
  /** What to call it in errors, such as "Claude". */
  name: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  link: (url: URL) => boolean;
  /** What to do after a successful login, given all of its output; if this throws, the login does not count. */
  done?: (output: string) => void;
  /** Cleans up after the process ends. */
  cleanup?: () => void;
}

/** Runs the official login program and waits for the link. */
export function startLogin(p: LoginProgram): Promise<PendingLogin> {
  // People open the browser themselves, since the service is often on another machine. xdg-open ignores BROWSER when it
  // finds a graphical desktop, so both are needed.
  const env = leaveDesktop({ ...p.env, BROWSER: '/usr/bin/true' });
  const child = spawn(p.command, p.args, { cwd: p.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let [out, err] = ['', ''];
  child.stderr.on('data', (d) => {
    err = `${err}${d}`.slice(-4000);
  });
  // Writing the code after the process has exited gives EPIPE; the exit code is what counts.
  child.stdin.on('error', () => {});
  const ended = new Promise<number>((resolve) => {
    child.on('error', (e) => {
      err ||= e.message;
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
  let waiting = true;
  const cancel = () => {
    waiting = false;
    child.kill();
  };
  const idle = setTimeout(cancel, IDLE_MS);
  void ended.then(() => {
    waiting = false;
    p.cleanup?.();
    clearTimeout(idle);
  });

  const finish = async (code: string) => {
    const text = code.trim();
    if (!text || text.length > MAX_CODE || /\s/.test(text)) throw new Error(tr`The code is incomplete. Copy it again.`);
    if (!waiting) throw new Error(tr`The sign-in link has expired.`);
    waiting = false;
    const late = setTimeout(() => child.kill(), CODE_MS);
    child.stdin.write(`${text}\n`);
    const status = await ended;
    clearTimeout(late);
    if (status !== 0) throw new Error(reason(err, out));
    p.done?.(stripVTControlCharacters(out + err));
  };

  return new Promise((resolve, reject) => {
    const slow = setTimeout(() => {
      cancel();
      reject(new Error(tr`Cannot get the ${p.name} sign-in link: timed out`));
    }, LINK_MS);
    const look = () => {
      const url = findLink(`${out}\n${err}`, p.link);
      if (!url) return;
      clearTimeout(slow);
      resolve({
        url,
        get waiting() {
          return waiting;
        },
        finish,
        cancel,
        ended,
      });
    };
    child.stdout.on('data', (d) => {
      out = `${out}${d}`.slice(-8000);
      look();
    });
    child.stderr.on('data', look);
    void ended.then(() => {
      clearTimeout(slow);
      reject(new Error(tr`Cannot get the ${p.name} sign-in link: ${reason(err, out)}`));
    });
  });
}
