// Repairing with one click (D-82): puts together the problems on the page the program can fix and fixes them all at
// once; if that needs administrator rights, the system asks for the password and the web page never touches it.
// The button carries no commands to run: what to repair is found by the server checking again on the spot (INV-12).
import { type Check, commandOf, rootAccess } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { checkComputer, checkPrograms, fixAll, repairsIn } from '../repairs.ts';
import { type Act, hasSandboxed, type Part, settingsOf, type Web } from './context.ts';
import { type Html, html, trHtml } from './html.ts';
import { alert, copy, more, poll, press, working } from './ui.ts';

/** How long a result that was just checked is used: checking starts several programs. */
const FRESH_MS = 30_000;

/** The current problems of this machine; without sandboxed it goes by the current mode. */
export function computer(w: Web, sandboxed = hasSandboxed(w)): Check[] {
  const old = w.computer;
  if (old && old.sandboxed === sandboxed && Date.now() - old.at < FRESH_MS) return old.list;
  const list = checkComputer(w.state.dataDir, sandboxed);
  w.computer = { at: Date.now(), sandboxed, list };
  return list;
}

/** Whether there are problems the program can fix. */
export const repairable = (w: Web) => repairsIn(computer(w)).length > 0;

export const repairRunning = (w: Web) => w.repair !== undefined && !w.repair.done && w.repair.failed === undefined;

function start(w: Web, o: { sandboxed: boolean; quiet: boolean }): Promise<void> {
  const job: NonNullable<Web['repair']> = { step: tr`Checking` };
  w.repair = job;
  const say = (step: string, waiting?: string) => {
    job.step = step;
    console.log(
      waiting
        ? tr`[repair] Administrator rights are needed. Enter the system password of the current user: ${waiting}.`
        : tr`[repair] ${step}`,
    );
  };
  const look = async () => {
    w.computer = undefined;
    return [...computer(w, o.sandboxed), ...(await checkPrograms(settingsOf(w)))];
  };
  return fixAll({ look, say, dialog: true, quiet: o.quiet }).then(
    (done) => {
      job.done = done;
      if (done.length) console.log(tr`[repair] Done: ${done.join(tr`; `)}`);
    },
    (e: Error) => {
      // Nobody pressed a button, so a failure does not bother them: the page still lists the problems and the button.
      if (o.quiet) w.repair = undefined;
      else job.failed = e.message;
      console.log(tr`[repair] ${e.message}`);
    },
  );
}

/** When the admin console is opened, whatever can be fixed without a password is fixed right away. */
export async function repairQuietly(w: Web) {
  const sandboxed = hasSandboxed(w);
  if (!repairRunning(w)) await start(w, { sandboxed, quiet: true });
}

const HOW = {
  free: '',
  dialog: tr`After you click, the system opens a window asking for your password.`,
  terminal: tr`After you click, go back to the terminal running team-harness and enter the system password.`,
  none: '',
};

/**
 * Shown above the results of the checks: being repaired, how it went, and how many items can be repaired with one
 * click. false if there is nothing to say.
 */
export function repairBox(w: Web, list: Check[], from: string, sandboxed = true): Html | false {
  if (repairRunning(w)) return poll(`repairing?from=${encodeURIComponent(from)}`, working(w.repair?.step ?? ''), 1000);
  const { done, failed } = w.repair ?? {};
  w.repair = undefined;
  const need = repairsIn(list);
  const said =
    failed !== undefined ? alert('bad', failed) : done?.length ? alert('ok', tr`Done: ${done.join(tr`; `)}.`) : '';
  if (!need.length) return said ? html`${said}` : false;
  const access = need.some((r) => r.root) ? rootAccess({ dialog: true }) : 'free';
  const commands = commandOf(need);
  // A dedicated user without sudo: left to an administrator, all in one command.
  if (access === 'none') {
    return html`${said}${alert('warn', html`${tr`The following problems need administrator rights to repair. Run this as a user with sudo rights:`}${copy(commands)}`)}`;
  }
  const what = need.map((r) => r.what).join(tr`; `);
  const button = press('repair', tr`Repair with one click`, {
    busy: tr`Repairing`,
    kind: 'mini',
    with: { mode: sandboxed ? 'sandbox' : 'direct' },
  });
  return html`${said}${alert('warn', trHtml`Can be repaired automatically: ${what}. ${HOW[access]}${more(tr`View the commands that will run`, copy(commands))}`, button)}`;
}

/** Goes back to the page it came from when done. */
export const backTo = (q: URLSearchParams): string => {
  const from = q.get('from') ?? '';
  return /^[a-z][a-z/?=-]*$/.test(from) ? from : './';
};

export const repairing: Part = (w, { q }) => {
  if (!repairRunning(w)) return { go: backTo(q) };
  return working(w.repair?.step ?? '');
};

export const repairAct: Act = (w, f) => {
  if (repairRunning(w)) return {};
  void start(w, { sandboxed: f.get('mode') !== 'direct', quiet: false });
  return {};
};
