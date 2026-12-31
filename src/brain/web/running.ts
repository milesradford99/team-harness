// How the service is doing and what to do for the configuration to take effect: a system service is restarted with a
// button; one running in a terminal can only be stopped there, as doing it from the web page would leave two brains
// running.
import { ENV_NOTE } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { alive, type Pulse, readPulse, readStarting } from '../pulse.ts';
import { type Booted, boot } from '../service.ts';
import type { Act, Web } from './context.ts';
import { type Html, html, trHtml } from './html.ts';
import { alert, copy, press } from './ui.ts';

/** on: ready; starting: the process is there but not ready yet. */
type Service = { state: 'on'; pulse: Pulse } | { state: 'starting' } | { state: 'off' };

export function serviceOf(w: Web): Service {
  const pulse = readPulse(w.state.db);
  if (pulse) return { state: 'on', pulse };
  return { state: readStarting(w.state.db) ? 'starting' : 'off' };
}

export const startCommand = (w: Web) => `team-harness start --data-dir ${w.state.dataDir}`;

/** One is running but not as a system service: someone started it in a terminal. */
export function inTerminal({ state: { db }, runner }: Web): boolean {
  const pid = (readPulse(db) ?? readStarting(db))?.pid;
  return pid !== undefined && alive(pid) && !(runner.active ?? runner.installed)();
}

/** Reminds to restart, followed by how to do it. */
export const restartNote = (w: Web, why: string): Html =>
  inTerminal(w)
    ? alert(
        'warn',
        html`${trHtml`${why} The service is running in a terminal. Press Ctrl-C in that terminal and then run it again:`}${copy(startCommand(w))}`,
      )
    : alert('warn', why, press('restart', tr`Restart the service`, { busy: tr`Restarting`, kind: 'mini' }));

/**
 * If the version changed but the service was not restarted, it still runs the old one: problems the new version fixed
 * still occur there.
 */
export function outdated(w: Web): Html | false {
  const [running, now] = [readPulse(w.state.db)?.version, w.versions?.current?.id];
  return (
    !!running &&
    !!now &&
    running !== now &&
    restartNote(w, tr`The service still runs version ${running}. Restart it to use the current version ${now}.`)
  );
}

const IN_TERMINAL = tr`The service is running in a terminal; nothing was changed. Press Ctrl-C in that terminal to stop it first.`;
export const STILL_STARTING = tr`The service is still starting and not ready yet; please wait a moment. "Service status" shows the progress and the logs.`;

/** Restarts the system service. Does not touch one that is already running in a terminal. */
async function launch(w: Web, said: (b: Booted) => string) {
  if (inTerminal(w)) return { bad: IN_TERMINAL };
  const b = await boot(w.state, w.runner);
  return { good: b.ready ? said(b) : STILL_STARTING };
}

export const runActs: Record<string, Act> = {
  restart: (w) =>
    launch(w, ({ notes }) =>
      [
        tr`The service was restarted, and the current configuration is in effect.`,
        ...notes.filter((n) => n.startsWith(ENV_NOTE)),
      ].join(' '),
    ),
};
