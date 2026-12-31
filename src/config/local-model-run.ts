// Runs the small local model (D-114): one process that only listens on this machine and needs a password. While a bot
// uses it the service watches over it, restarting it when it exits and stopping it when it is no longer used; the setup
// wizard starts one temporarily for checking.
import { type ChildProcess, spawn } from 'node:child_process';
import { Agent, get } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import { everyBot } from './bots.ts';
import { readPrivateJson, writePrivateJson } from './files.ts';
import { homeOf, isDownloaded, MODEL_NAME, modelFile, runnerDir } from './local-model.ts';
import type { Settings } from './settings.ts';

/** The context window, the same as in the bot's settings: beyond this the agent compacts first. */
export const LOCAL_WINDOW = 100_000;

interface Saved {
  /** Which account it was registered as; the password is its API key. */
  account: string;
  port: number;
  /** On machines where the graphics card does not work, this is remembered and the CPU is used from then on. */
  cpu?: boolean;
}
const savedAt = (dataDir: string) => join(homeOf(dataDir), 'run.json');
export function savedLocal(dataDir: string): Saved | undefined {
  try {
    return readPrivateJson(savedAt(dataDir)) as Saved | undefined;
  } catch {
    return undefined;
  }
}
export const saveLocal = (dataDir: string, s: Saved) => writePrivateJson(savedAt(dataDir), s);
export const localUrl = (port: number) => `http://127.0.0.1:${port}`;

/** Whether any bot uses it. */
export const usesLocal = (s: Settings | undefined, dataDir: string): boolean => {
  const saved = savedLocal(dataDir);
  return !!s && !!saved && everyBot(s).some((b) => b.settings.model?.account === saved.account);
};

/** Not fetch: with proxy variables set, that would send even local addresses to the proxy. */
const ask = (port: number, path: string, key = '') =>
  new Promise<number>((resolve) => {
    const o = { headers: { 'x-api-key': key }, agent: new Agent(), timeout: 2000 };
    const req = get(`${localUrl(port)}${path}`, o, (r) => resolve(r.resume().statusCode ?? 0));
    req.on('error', () => resolve(0)).on('timeout', () => req.destroy());
  });
/** Ready, and started by us: the password matches. */
export const answering = async (port: number, key: string) =>
  (await ask(port, '/health')) === 200 && (await ask(port, '/v1/models', key)) === 200;

/**
 * The model process exits with us: when our end of its input closes, the wrapper stops it, so nothing stays behind even
 * after a kill.
 */
const WITH_US =
  '"$@" </dev/null & p=$!; { cat <&3 >/dev/null; kill $p 2>/dev/null; } & c=$!; wait $p; s=$?; kill $c 2>/dev/null; exit $s';

function launch(dataDir: string, { port, cpu }: Saved, key: string): ChildProcess {
  const args = [
    ...['-m', modelFile(dataDir), '--alias', MODEL_NAME, '--host', '127.0.0.1', '--port', String(port)],
    // Answers one at a time and queues the rest; thinking is off, since a small model thinks a lot and answers slowly.
    ...['-c', String(LOCAL_WINDOW), '-np', '1', '--cache-ram', '1024', '--reasoning', 'off', '--no-ui'],
    ...(cpu ? ['--device', 'none'] : []),
  ];
  const { PATH, HOME, LANG } = process.env;
  // The password goes through an environment variable, since others on this machine can see the command line.
  const env = { PATH, HOME, LANG, LLAMA_API_KEY: key };
  const bin = join(runnerDir(dataDir), 'llama-server');
  return spawn('sh', ['-c', `exec 3<&0; ${WITH_US}`, 'local-model', bin, ...args], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env,
  });
}

export interface Running {
  /** It exited by itself. */
  left(): boolean;
  stop(): Promise<void>;
}

const LOAD_MS = 120_000;

/** Starts one and waits until it can answer. If the graphics card does not work, uses the CPU and remembers that. */
export async function startLocal(dataDir: string, key: string): Promise<Running> {
  if (!isDownloaded(dataDir)) throw new Error(tr`The files of the local model are incomplete; download it again.`);
  const saved = savedLocal(dataDir);
  if (!saved) throw new Error(tr`The local model is not set up yet.`);
  for (const cpu of saved.cpu ? [true] : [false, true]) {
    const child = launch(dataDir, { ...saved, cpu }, key);
    child.on('error', () => {});
    const gone = new Promise<void>((r) => child.once('close', () => r()));
    let left = false;
    void gone.then(() => {
      left = true;
    });
    const stop = async () => {
      child.stdin?.end();
      await gone;
    };
    for (const until = Date.now() + LOAD_MS; !left && Date.now() < until; await delay(300)) {
      if (!(await answering(saved.port, key))) continue;
      if (cpu && !saved.cpu) saveLocal(dataDir, { ...saved, cpu });
      return { left: () => left, stop };
    }
    await stop();
  }
  throw new Error(tr`The local model did not start, possibly because there is not enough memory.`);
}

/** If it keeps failing to start, wait longer before trying again. */
const AGAIN_MS = [2000, 10_000, 60_000];

/**
 * Watches over it while the service runs: keeps it up while a bot uses it and stops it when not. Returns how to stop.
 * Does not wait for it to be ready, which would slow down the start; tasks that cannot reach the model meanwhile retry
 * automatically (D-70).
 */
export function keepLocal(o: {
  dataDir: string;
  settings: () => Settings;
  key: (account: string) => string | undefined;
  log: (m: string, level?: 'warn' | 'info') => void;
  everyMs?: number;
}): () => Promise<void> {
  let running: Running | undefined;
  let fails = 0;
  let next = 0;
  let busy = false;
  const look = async () => {
    const saved = savedLocal(o.dataDir);
    const key = saved && o.key(saved.account);
    const want = usesLocal(o.settings(), o.dataDir);
    if (running && (!want || running.left())) {
      if (want) o.log(tr`The local model exited and is being restarted`, 'warn');
      await running.stop();
      running = undefined;
    }
    if (!want || !key || !saved || running || Date.now() < next) return;
    // The one the setup wizard is checking is still running, or someone started their own: use that for now and start
    // ours when it is gone.
    if (await answering(saved.port, key)) return;
    try {
      running = await startLocal(o.dataDir, key);
      fails = 0;
      o.log(tr`The local model has started`, 'info');
    } catch (e) {
      next = Date.now() + (AGAIN_MS[Math.min(fails++, AGAIN_MS.length - 1)] as number);
      o.log((e as Error).message);
    }
  };
  const tick = () => {
    if (busy) return;
    busy = true;
    look()
      .catch((e: Error) => o.log(e.message))
      .finally(() => {
        busy = false;
      });
  };
  tick();
  const timer = setInterval(tick, o.everyMs ?? 3000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    // Does not wait for one still starting; it exits with us.
    await running?.stop();
  };
}
