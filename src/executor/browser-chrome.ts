// The Chrome used for website logins (D-93): which version, how to start it and how to talk to it. It is controlled
// through a pipe between parent and child process; no debugging port is open.
import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { Program } from '../contracts/index.ts';
import { language, locale, tr } from '../lang/index.ts';

/**
 * Google's Chrome for Testing, made for automation; it does not update itself. To change the version: npm run chrome --
 * <version>.
 */
export const CHROME_VERSION = '159.0.8154.112';
const SHA256: Record<string, [name: string, sha256: string]> = {
  'linux-x64': ['linux64', '6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb'],
  'linux-arm64': ['linux-arm64', 'e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d'],
};

/** The build for this machine; undefined if it is not supported. */
export function chromeProgram(on = `linux-${process.arch}`): Program | undefined {
  const [name, sha256] = SHA256[on] ?? [];
  if (!name || !sha256) return undefined;
  const bin = `chrome-${name}`;
  const from = 'https://storage.googleapis.com/chrome-for-testing-public';
  return { url: `${from}/${CHROME_VERSION}/${name}/${bin}.zip`, sha256, bin };
}

const FLAGS = [
  '--remote-debugging-pipe',
  // No display is needed; windows are still drawn as usual.
  '--ozone-platform=headless',
  '--window-size=1280,900',
  `--lang=${locale}`,
  `--accept-lang=${{ en: 'en-US,en;q=0.9', zh: 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7' }[language]}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  '--disable-background-networking',
  // Removes navigator.webdriver=true, so that sites such as X and Douyin do not take it for an automated script when
  // signing in or opening a new tab.
  '--disable-blink-features=AutomationControlled',
  '--disable-dev-shm-usage',
  // A machine without a desktop has no keychain. Logins are protected by the permissions of the data directory, like
  // other credentials.
  '--password-store=basic',
];

/** Increase this after changing the options; after an update the keeper process then restarts to apply them. */
export const CHROME_FLAGS_REV = 2;

type Params = Record<string, unknown>;
export interface ChromeEvent {
  method: string;
  params: Params;
  sessionId?: string;
}

export interface Chrome {
  /** Sends a DevTools protocol command; throws if Chrome refuses it. */
  send(method: string, params?: Params, sessionId?: string): Promise<Params>;
  onEvent(f: (e: ChromeEvent) => void): void;
  /** Called on exit; said is the last lines it printed. */
  onExit(f: (said: string) => void): void;
  close(): void;
}

const MISSING = /error while loading shared libraries: (\S+?):/;
/** Says in plain words why it did not start. */
export function whyNot(said: string): string {
  const lib = MISSING.exec(said)?.[1];
  if (lib)
    return tr`This machine lacks ${lib}, a system library Chrome needs. Install it with the system's package manager and try again`;
  if (/No usable sandbox/.test(said))
    return tr`The system does not allow Chrome's own sandbox. See the runtime environment under "Service status" in the admin console`;
  return tr`Chrome exited: ${said.trim().split('\n').at(-1)?.slice(0, 300) || tr`no output`}`;
}

export function chromeFlags(profile: string, proxy = ''): string[] {
  // Without a network line, the machine's proxy is not used, as with tool processes; with one, the line's local proxy
  // is used to reach websites abroad.
  const net = proxy ? [`--proxy-server=${proxy}`] : ['--no-proxy-server'];
  return [...FLAGS, ...net, `--user-data-dir=${profile}`, 'about:blank'];
}

export function launchChrome(file: string, profile: string, proxy = ''): Chrome {
  const env = Object.fromEntries(
    ['PATH', 'HOME', 'LANG', 'LD_LIBRARY_PATH', 'TZ'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
  );
  const child = spawn(file, chromeFlags(profile, proxy), {
    // Crash reports are kept here too, not written to the home directory.
    env: { ...env, BREAKPAD_DUMP_LOCATION: profile },
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
  });
  const [, , err, to, from] = child.stdio as unknown as [null, null, Readable, Writable, Readable];
  let said = '';
  err.on('data', (d: Buffer) => {
    said = (said + d).slice(-4000);
  });
  const waiting = new Map<number, { done: (r: Params) => void; fail: (e: Error) => void }>();
  let hear: (e: ChromeEvent) => void = () => {};
  let left: (said: string) => void = () => {};
  let gone = false;
  const exited = () => {
    if (gone) return;
    gone = true;
    for (const w of waiting.values()) w.fail(new Error(whyNot(said)));
    waiting.clear();
    left(said);
  };
  child.on('error', (e) => {
    said += e.message;
    exited();
  });
  child.on('close', exited);
  to.on('error', () => {});
  // Every message ends with \0. One may arrive in several pieces, split in the middle of a character.
  let parts: Buffer[] = [];
  const read = (text: string) => {
    const m = JSON.parse(text) as ChromeEvent & { id?: number; result?: Params; error?: { message: string } };
    if (m.id === undefined) return hear(m);
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.fail(new Error(m.error.message));
    else w?.done(m.result ?? {});
  };
  from.on('data', (d: Buffer) => {
    let rest = d;
    for (let end = rest.indexOf(0); end >= 0; end = rest.indexOf(0)) {
      read(Buffer.concat([...parts, rest.subarray(0, end)]).toString('utf8'));
      parts = [];
      rest = rest.subarray(end + 1);
    }
    if (rest.length) parts.push(rest);
  });
  let last = 0;
  return {
    send(method, params = {}, sessionId) {
      if (gone) return Promise.reject(new Error(whyNot(said)));
      const id = ++last;
      return new Promise((done, fail) => {
        waiting.set(id, { done, fail });
        to.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
      });
    },
    onEvent: (f) => {
      hear = f;
    },
    onExit: (f) => {
      left = f;
    },
    // The login is only written to disk on a normal exit; if it has not gone after a few seconds, end it by force.
    close() {
      void this.send('Browser.close').catch(() => {});
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    },
  };
}
