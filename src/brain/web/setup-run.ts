// What happens after the model and Feishu are set up, without anyone having to click through it: creates the Harness
// repository on this machine, starts the service and creates the first group (D-113).
// How far it is gets checked every time instead of being recorded: after closing it halfway, opening it again
// continues, and nothing is done twice.
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../../lang/index.ts';
import { boot } from '../service.ts';
import { type Act, grantsOf, mark, marks, type SetupJob, settingsOf, type Web } from './context.ts';
import { reportOf } from './feishu-link.ts';
import { groupsOf, newGroup } from './groups-list.ts';
import { type Html, html, trHtml } from './html.ts';
import { finished } from './layout.ts';
import { makeLocal } from './local-harness.ts';
import { serviceOf } from './running.ts';
import { press } from './ui.ts';

export const GROUP_NAME = 'Team Harness';
type Stage = NonNullable<SetupJob['failed']>['at'];

/**
 * Who starts the service: auto installs it as a system service, hand means they run it in a terminal themselves. If
 * nothing is recorded, an earlier version was installed halfway, so it asks first.
 */
const SERVICE = 'setup-service';
const serviceBy = (w: Web) => marks(w).get(SERVICE);
export const useService = (w: Web) => mark(w, SERVICE, 'auto');

/** The number of the first group; `-` means it could not be created and a private chat is used for now. */
const GROUP = 'setup-group';
export const firstGroup = (w: Web) => marks(w).get(GROUP);
export const usePrivateChat = (w: Web) => mark(w, GROUP, '-');

/**
 * Says before Feishu is confirmed what will be done automatically next; whoever does not want the service installed can
 * say so here.
 */
export function willDo(w: Web): Html {
  if (finished(w)) return html``;
  // Once there is a Harness repository, the service builds the shared environment in the background (D-75), which
  // downloads quite a lot, so say it first.
  const tools = tr`After that, common tools are downloaded in the background, about 600 MB; you can already use everything.`;
  return serviceBy(w) === 'hand'
    ? html`<div class="aside">${trHtml`When this is done, the group "${GROUP_NAME}" is created automatically. You run the service in a terminal yourself. ${tools} ${press('setup-service', tr`Install the service instead`, { kind: 'text mini', with: { by: 'auto' } })}`}</div>`
    : html`<div class="aside">${trHtml`When this is done, a service that starts with the machine is installed and the group "${GROUP_NAME}" is created automatically. ${tools} ${press('setup-service', tr`Do not install the service, only run it in a terminal`, { kind: 'text mini', with: { by: 'hand' } })}`}</div>`;
}

export const byHandActs: Record<string, Act> = {
  'setup-service': (w, f) => {
    mark(w, SERVICE, f.get('by') === 'hand' ? 'hand' : 'auto');
    return {};
  },
};

/**
 * Where to go once Feishu is set up: straight to using it if everything is there during the installation; stays on the
 * page for Feishu if permissions are missing or it is not known who the admin is.
 */
export async function onward(w: Web): Promise<string> {
  const here = 'guide/feishu';
  if (finished(w)) return here;
  const r = await reportOf(w);
  const known = grantsOf(w)
    .admins()
    .some((a) => a.startsWith('feishu:'));
  const all = r && !r.problem && r.needs.every((n) => n.granted) && r.event !== false && r.callback !== false;
  if (!all || !known) return here;
  if (!serviceBy(w)) useService(w);
  return 'guide/start';
}

const online = (w: Web) => {
  const s = serviceOf(w);
  return s.state === 'on' && s.pulse.online;
};

/** Whether each item is done. */
export const DONE: Record<Stage, (w: Web) => boolean> = {
  harness: (w) => settingsOf(w)?.harness !== undefined,
  service: online,
  group: (w) => firstGroup(w) !== undefined,
};
const STAGES = Object.keys(DONE) as Stage[];
export const stageOf = (w: Web): Stage | undefined => STAGES.find((s) => !DONE[s](w));

/** Waiting for them to start the service. */
export const byHand = (w: Web) => serviceBy(w) !== 'auto' && serviceOf(w).state === 'off';

/**
 * The first start prepares the runtime environment, which takes a few minutes on slow machines; Feishu usually connects
 * within seconds.
 */
const START_SECONDS = 240;
const CONNECT_SECONDS = 60;

async function wait(seconds: number, ready: () => boolean): Promise<boolean> {
  for (const until = Date.now() + seconds * 1000; Date.now() < until; await delay(500)) if (ready()) return true;
  return ready();
}

const DO: Record<Stage, (w: Web) => Promise<void>> = {
  harness: async (w) => void (await makeLocal(w)),
  service: async (w) => {
    // One that is running or starting is not restarted: it may have been started the last time the page was open, or it
    // may run in a terminal.
    if (serviceOf(w).state === 'starting') await wait(START_SECONDS, () => serviceOf(w).state !== 'starting');
    if (serviceOf(w).state !== 'on') {
      // One that was started in a terminal and has exited is not installed as a service for them: goes back to the page
      // with the command.
      if (serviceBy(w) !== 'auto') return;
      const { notes } = await boot(w.state, w.runner, { patient: true });
      if (notes.length && w.setup) w.setup.notes = notes;
    }
    if (!(await wait(CONNECT_SECONDS, () => online(w))))
      throw new Error(
        tr`The service has started but is not connected to Feishu yet. Check the network of this machine and retry.`,
      );
  },
  group: async (w) => {
    // Uses the one created last time that could not be recorded any more, instead of creating it twice.
    const mine = (await groupsOf(w)).find(
      (g) => g.name === GROUP_NAME && !g.external && g.bots.some((b) => !b.id && b.open),
    );
    const { group = mine?.id, bad } = mine ? {} : await newGroup(w, GROUP_NAME);
    if (!group) throw new Error(bad);
    mark(w, GROUP, group);
  },
};

/** Starts or continues. If something fails it stops there until someone clicks retry. */
export function carryOn(w: Web) {
  if (finished(w) || w.setup?.running || w.setup?.failed) return;
  const job: SetupJob = { running: true, ...(w.setup?.notes ? { notes: w.setup.notes } : {}) };
  w.setup = job;
  const run = async () => {
    let at: Stage | undefined;
    try {
      for (at = stageOf(w); at; at = stageOf(w)) {
        if (at === 'service' && byHand(w)) return;
        await DO[at](w);
      }
    } catch (e) {
      job.failed = { at: at ?? 'service', why: (e as Error).message };
    } finally {
      job.running = false;
    }
  };
  void run();
}
