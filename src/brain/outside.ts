// The service's side of the program outside (D-122): `team-harness outside`, which that program starts in the virtual
// machine, says which ports to open and passes on the request to update. It works while the service is not running, and
// an update of the service does not end it, so updates and this process meet in two files in the data directory.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { outside } from '../computers/index.ts';
import { readSettings, type Settings } from '../config/index.ts';
import { type FromHost, type FromService, lines, type Open, PROTOCOL } from '../host/index.ts';
import { tr } from '../lang/index.ts';
import { busy, pastJobs, SessionStore, WaitStore } from '../session/index.ts';
import { addresses } from './background.ts';
import type { State } from './state.ts';

const LOOK_MS = 1000;
/** Said again after this long even without a change, or the other side takes the connection for dead. */
const AGAIN_MS = 10_000;
/** Fetching takes a moment and the program outside restarts, at worst twice. */
const UPDATE_MS = 5 * 60_000;

/** `request`: written by an update. `host`: the last thing the program outside said, and when. */
const file = (dataDir: string, name: 'request' | 'host') => join(dataDir, `outside-${name}.json`);

function read<T>(dataDir: string, name: 'request' | 'host'): T | undefined {
  try {
    return JSON.parse(readFileSync(file(dataDir, name), 'utf8')) as T;
  } catch {
    return undefined;
  }
}
function write(dataDir: string, name: 'request' | 'host', value: object) {
  const to = file(dataDir, name);
  writeFileSync(`${to}.next`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${to}.next`, to);
}

/** The ports colleagues need: the entry for computers and the one for pairing, the task page, and web services. */
export function wanted(settings: Settings | undefined, waits: WaitStore): Open[] {
  if (!settings) return [];
  const { computers, taskPage } = settings;
  const [address] = addresses(settings);
  const web = pastJobs(waits).filter((j) => !j.ended && j.kind === 'serve' && j.job.inside && j.job.port);
  return [
    ...(computers ? [computers.port, computers.port + 1].map((port) => ({ address: computers.listen, port })) : []),
    ...(taskPage ? [{ address: taskPage.listen, port: taskPage.port }] : []),
    ...(address ? web.map((j) => ({ address, port: j.job.port as number })) : []),
  ];
}

/** Runs until the program outside goes away. */
export async function talkToOutside({ dataDir, db }: State): Promise<void> {
  if (!outside()) throw new Error(tr`This command is for the program on the computer outside the virtual machine.`);
  // Both create their tables, which are missing until the service has run once.
  new SessionStore(db);
  const waits = new WaitStore(db);
  let over = false;
  const heard = (text: string) => {
    write(dataDir, 'host', { ...(JSON.parse(text) as FromHost), at: Date.now() });
  };
  process.stdin.on(
    'data',
    lines(heard, () => {}),
  );
  process.stdin.on('close', () => {
    over = true;
  });
  let open: Open[] = [];
  for (let [last, at] = ['', 0]; !over; await delay(LOOK_MS)) {
    try {
      open = wanted(readSettings(dataDir), waits);
    } catch {
      // A configuration being edited by hand: what is open stays open.
    }
    const update = read<{ id: string }>(dataDir, 'request');
    const said: FromService = {
      protocol: PROTOCOL,
      open,
      idle: !busy(db),
      ...(update ? { update: { id: update.id } } : {}),
    };
    const text = JSON.stringify(said);
    if (text === last && Date.now() - at < AGAIN_MS) continue;
    [last, at] = [text, Date.now()];
    process.stdout.write(`${text}\n`);
  }
}

type Host = FromHost & { at: number };

/**
 * Has the program outside update itself, which comes before updating the service. Throws if it did not work; it is then
 * back at the version from before. Does nothing on a Linux machine.
 */
export async function updateOutside(dataDir: string, signal?: AbortSignal, ms = UPDATE_MS): Promise<void> {
  if (!outside()) return;
  const id = randomUUID();
  write(dataDir, 'request', { id });
  try {
    for (const end = Date.now() + ms; Date.now() < end; await delay(200, undefined, { signal })) {
      const done = read<Host>(dataDir, 'host')?.updated;
      if (done?.id !== id) continue;
      if (done.error) throw new Error(tr`The program on this computer was not updated: ${done.error}`);
      return;
    }
    throw new Error(
      tr`The program on this computer did not answer. Run team-harness vm on it to see what is wrong, then update again.`,
    );
  } finally {
    rmSync(file(dataDir, 'request'), { force: true });
  }
}

/** Refuses a version of the service that the program outside does not understand. */
export function fitsOutside(dataDir: string, protocol: () => number | undefined, branch: string | undefined) {
  if (!outside()) return;
  const wanted = protocol();
  if (wanted === undefined)
    throw new Error(tr`This version is too old to run in the virtual machine on this computer. Choose a newer one.`);
  const host = read<Host>(dataDir, 'host');
  if (!host || host.protocol === wanted) return;
  throw new Error(
    tr`This version needs another version of the program on this computer. Run this on the computer, then try again within 30 minutes: team-harness vm update ${branch ?? ''}`,
  );
}
