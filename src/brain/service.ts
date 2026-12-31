// Installs the brain as a service that starts with the machine, or restarts it. Shared by the commands (cli.ts) and the
// web pages.
import { realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { proxyFile } from '../computers/index.ts';
import {
  everyBot,
  installService,
  readSettings,
  recentLog,
  removeService,
  runNode,
  type Settings,
  serviceStatus,
  Versions,
} from '../config/index.ts';
import { tr } from '../lang/index.ts';
import { readPulse, readStarting } from './pulse.ts';
import type { State } from './state.ts';
import type { Runner } from './web/context.ts';

// The same as the first line of cli.ts; the second is the Agent SDK's warning that bypass does not ask for each tool,
// which is exactly what we want (claude-code.ts).
const FLAGS = ['ExperimentalWarning', 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED'].map((w) => `--disable-warning=${w}`);

/**
 * The command of the current version, written as arguments for node. If the version was switched in another window, it
 * is not the one running now.
 */
export function currentCli(): string[] {
  const id = Versions.here()?.current?.id;
  const cli = id ? Versions.here()?.cli(id) : realpathSync(fileURLToPath(new URL('./cli.ts', import.meta.url)));
  return [...FLAGS, cli as string];
}

/** The environment variables named in each bot's direct.env. */
export const directVars = (settings: Settings) => [
  ...new Set(everyBot(settings).flatMap((b) => b.settings.direct?.env ?? [])),
];

/**
 * Installs and starts it; if it is installed already, restarts it. Returns warnings to show to people, and throws if it
 * fails.
 */
export function startService(dataDir: string): string[] {
  const settings = readSettings(dataDir);
  if (settings?.channel !== 'feishu')
    throw new Error(tr`The terminal channel cannot run in the background. Run team-harness to connect Feishu first.`);
  // How the service is written is decided by the version that will run.
  if (Versions.running && Versions.here()?.current?.id !== Versions.running) {
    const said = runNode([...currentCli(), 'service', 'install', '--data-dir', dataDir]);
    return [...said.matchAll(/^(?:注意：|Note: )(.*)$/gm)].map((m) => m[1] as string);
  }
  const command = [process.execPath, ...currentCli(), 'start', '--data-dir', dataDir];
  return installService({
    command,
    env: process.env,
    keep: directVars(settings),
    proxyFile: proxyFile(),
  });
}

export const systemService: Runner = {
  start: startService,
  stop: removeService,
  installed: () => serviceStatus() !== undefined,
  active: () => serviceStatus() === 'active',
  failed: () => serviceStatus() === 'failed',
};

/** If it is not up after this long, people are told; one that is still starting has not failed. */
const BOOT_SECONDS = 40;
/**
 * An update has to know whether it worked to decide about switching back; waits at most this long for one that is still
 * starting.
 */
const PATIENT_SECONDS = 240;

export interface Booted {
  /** Warnings to show to people. */
  notes: string[];
  /** It is running; false means it is still starting and not ready. */
  ready: boolean;
}

/**
 * Starts or restarts it and returns only once it is really running. patient: keeps waiting for an outcome while it is
 * starting.
 */
export async function boot(
  { dataDir, db }: State,
  runner: Runner,
  { seconds = BOOT_SECONDS, patient = false } = {},
): Promise<Booted> {
  const since = Date.now();
  const notes = runner.start(dataDir);
  // A different process means it came up and exited again, so it no longer counts as "still starting".
  const tried = new Set<number>();
  for (const started = Date.now(); ; await delay(500)) {
    if ((readPulse(db)?.startedAt ?? 0) > since) return { notes, ready: true };
    if (runner.failed?.()) break;
    const now = readStarting(db);
    if (now && now.startedAt > since) tried.add(now.pid);
    const waited = Date.now() - started;
    if (waited < seconds * 1000) continue;
    if (!now || tried.size !== 1 || waited > PATIENT_SECONDS * 1000) break;
    if (!patient) return { notes, ready: false };
  }
  const log = recentLog(12)
    .map((l) => l.text)
    .join('\n');
  throw new Error(
    tr`The service was installed but did not start. ${log ? tr`Recent log:\n${log}` : tr`There is no log yet.`}`,
  );
}
