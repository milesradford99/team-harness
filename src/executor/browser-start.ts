// Finds the process that looks after Chrome, or starts one (D-93). The service and the admin console may both want it
// at once; only one is started.
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { language, tr } from '../lang/index.ts';
import { CHROME_FLAGS_REV } from './browser-chrome.ts';
import type { KeeperAt } from './browser-keeper.ts';

const KEEPER = fileURLToPath(new URL('./browser-keeper.ts', import.meta.url));
/** The longest to wait for Chrome to start: normally a second or two, longer on a busy machine. */
const START_MS = 30_000;

async function ask(at: KeeperAt, what: string, body: object = {}): Promise<Record<string, string>> {
  const headers = { authorization: `Bearer ${at.secret}` };
  const res = await fetch(`http://127.0.0.1:${at.port}/${what}`, {
    ...{ method: 'POST', headers, body: JSON.stringify(body) },
    signal: AbortSignal.timeout(START_MS),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(text || tr`The browser did not respond`), { said: true });
  return JSON.parse(text) as Record<string, string>;
}

const launch = (home: string, file: string, proxy: string) =>
  new Promise<void>((done, fail) => {
    const env = Object.fromEntries(
      ['PATH', 'HOME', 'LANG', 'LD_LIBRARY_PATH', 'TZ', 'TH_BROWSER_IDLE_MS'].flatMap((k) =>
        process.env[k] ? [[k, process.env[k]]] : [],
      ),
    );
    // A process of its own: when the console closes, the service can keep using it, and the other way round.
    env.TEAM_HARNESS_LANGUAGE = language;
    const child = fork(KEEPER, [home, file, proxy], { cwd: home, detached: true, env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(tr`Chrome did not start within ${START_MS / 1000} seconds`));
    }, START_MS);
    const end = (e?: Error) => {
      clearTimeout(timer);
      child.unref();
      if (e) fail(e);
      else done();
    };
    child.on('message', (m: { failed?: string }) => end(m.failed ? new Error(m.failed) : undefined));
    child.on('error', end);
    child.on('exit', () => end(new Error(tr`Chrome did not start`)));
  });

/**
 * home: where the keeper's record and the logins are. file: the Chrome program. proxy: the network line's current local
 * proxy.
 */
export function keeperIn(home: string, file: string, proxy = () => '') {
  const lock = join(home, 'starting');
  const now = (): KeeperAt | undefined => {
    try {
      return JSON.parse(readFileSync(join(home, 'at.json'), 'utf8')) as KeeperAt;
    } catch {
      return undefined;
    }
  };
  /** Running, and with the current version and proxy. */
  const alive = async (): Promise<KeeperAt | undefined> => {
    const at = now();
    if (!at) return undefined;
    const ok = await ask(at, 'ping').then(
      () => true,
      () => false,
    );
    if (ok && at.file === file && (at.proxy ?? '') === proxy() && at.flags === CHROME_FLAGS_REV) return at;
    if (ok) await ask(at, 'stop').catch(() => {});
    return undefined;
  };

  /**
   * The service and the console may start it at the same time: whoever creates the directory first does it, and the
   * other waits.
   */
  const reach = async (): Promise<KeeperAt> => {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    for (const until = Date.now() + START_MS * 2; Date.now() < until; await sleep(100)) {
      const at = await alive();
      if (at) return at;
      try {
        mkdirSync(lock);
      } catch {
        // Left behind by a start that was killed halfway.
        if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > START_MS * 2)
          rmSync(lock, { recursive: true, force: true });
        continue;
      }
      try {
        // If the last one has only just exited, the login directory may still be in use; wait a moment and try once
        // more.
        if (!(await alive()))
          await launch(home, file, proxy()).catch(() => sleep(1500).then(() => launch(home, file, proxy())));
      } finally {
        rmSync(lock, { recursive: true, force: true });
      }
    }
    throw new Error(tr`The browser did not start. Try again later`);
  };
  return { now, ask, alive, reach };
}
