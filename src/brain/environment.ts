// The team's shared environment (D-75): watches env/setup.sh in the Harness repository and has the executor rebuild it
// in the background when it changes.
// The repository is updated when a new thread starts and regularly by watch.ts; here only the local copy is read.
import { assignSubids, type Check, installPrograms, liftUserns, repairable } from '../config/index.ts';
import { type Snapshots, snapshotMissing, snapshotProblem, snapshotState } from '../executor/index.ts';
import { language, tr } from '../lang/index.ts';

const TICK_MS = 5000;

/** Returns how to stop. */
export function keepEnvironment(
  snapshots: Snapshots,
  setup: () => Promise<string | undefined>,
  log: (msg: string) => void,
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const tick = async () => {
    try {
      snapshots.want(await setup());
    } catch (e) {
      log(tr`Cannot read the install script of the shared environment: ${(e as Error).message}`);
    }
    if (!stopped) timer = setTimeout(tick, TICK_MS);
  };
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

const when = (at: number) => new Date(at).toLocaleString(language, { hour12: false });

/**
 * Whether this machine can build the shared environment; empty if it can. The setup
 * wizard checks it in the first step instead of leaving it to the first session.
 * If uidmap is missing it also looks at the system's restriction: both are fixed together with one authorization.
 */
export function checkSnapshotSupport(sandboxed: boolean): Check[] {
  const problem = snapshotProblem();
  // Without bwrap the sandbox mode cannot run at all, which the check of the runtime environment already reports.
  const missing = problem ? snapshotMissing() : [];
  const bwrap = missing.includes('bwrap');
  if (!problem || (sandboxed && bwrap && missing.length === 1)) return [];
  const text = tr`The shared environment cannot be used, so threads use the tools installed on this machine: ${problem}`;
  const lift = liftUserns();
  if (bwrap && !sandboxed) return [installPrograms('warn', text, ['bwrap', 'newuidmap'])];
  if (problem.includes('newuidmap')) {
    const more = lift
      ? [
          repairable(
            'warn',
            tr`The system restricts user namespaces of ordinary users, so the shared environment cannot be built`,
            lift,
          ),
        ]
      : [];
    return [installPrograms('warn', text, ['newuidmap']), ...more];
  }
  if (/subuid|subgid/.test(problem)) return [repairable('warn', text, assignSubids())];
  const fix = tr`Ask a system administrator to allow user namespaces for ordinary users. Without it everything else still works`;
  return [
    lift
      ? repairable('warn', text, lift)
      : { level: 'warn', text, ...(missing.length || problem.includes(process.arch) ? {} : { fix }) },
  ];
}

/** Self-check: when the shared environment was built, and whether the last attempt succeeded. */
export function checkEnvironment(dataDir: string, script: string | undefined, sandboxed: boolean): Check[] {
  if (script === undefined) return [];
  if (!script.trim())
    return [
      {
        level: 'ok',
        text: tr`The shared environment is disabled (env/setup.sh is empty); threads use the tools installed on this machine`,
      },
    ];
  const unsupported = checkSnapshotSupport(sandboxed);
  if (unsupported.length) return unsupported;
  const { current, failed, building } = snapshotState(dataDir);
  const now = current
    ? tr`The shared environment was built at ${when(current.builtAt)}`
    : tr`The shared environment has not been built yet; for now threads use the tools installed on this machine`;
  if (building)
    return [
      {
        level: 'ok',
        text: tr`Building the shared environment (started at ${when(building.at)}), which usually takes a few minutes. ${now}`,
      },
    ];
  if (!failed) return [{ level: current ? 'ok' : 'warn', text: now }];
  const text = tr`Updating the shared environment failed (${when(failed.at)}): ${failed.why}${current ? tr`. The previous one is still in use: ${now}` : ''}`;
  return [
    {
      level: 'warn',
      text,
      fix: tr`Fix env/setup.sh in the Harness repository; it is retried automatically once merged`,
      at: 'environment',
    },
  ];
}
