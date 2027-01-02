// The brain process (team-harness start), and the only place where everything is assembled: channels, sessions,
// executors and policy are connected here (scripts/governance/modules.ts).
// Which mode and agent each bot uses is wired up in seats.ts; what differs between the two modes is in sandboxed.ts and
// direct.ts.
//
// The configuration is config.json in the data directory (config/settings.ts), credentials are in secrets.json
// (config/secrets.ts).
// Who is an admin, which systems are connected and who may do what are all in the database, changed with team-harness
// commands and effective at once (D-60).
// If the brain reaches the model service through an HTTP proxy, it uses Node's NODE_USE_ENV_PROXY=1 with HTTPS_PROXY;
// processes in the sandbox do not inherit them.
import { everyBot, localModelRun, readSettings, type Settings, unknownSettings, Versions } from '../config/index.ts';
import { type AgentName, hasPushed, isOurs, keepRecord, leaveDesktop } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { SessionManager, type SessionManagerOptions } from '../session/index.ts';
import { AccountCards } from './account-cards.ts';
import { background } from './background.ts';
import { createChannel } from './channel.ts';
import { openComputers } from './computers.ts';
import { directRunOf, sessionRunOf } from './direct.ts';
import { keepEnvironment } from './environment.ts';
import { openHarness } from './harness.ts';
import { expiryWarning } from './keys.ts';
import type { Alarm } from './line.ts';
import { followLocalClicks, metBy } from './local-clicks.ts';
import { logTo } from './log.ts';
import { ProblemReports } from './problem-reports.ts';
import { ProblemWatch } from './problem-watch.ts';
import { claimRun, startPulse } from './pulse.ts';
import { keepRecycling } from './recycle.ts';
import { Reload, type Using } from './reload.ts';
import type { Later } from './sandboxed.ts';
import { openSeats } from './seats.ts';
import { directVars } from './service.ts';
import { SetupError, type State } from './state.ts';
import { taskPageFor } from './task-page.ts';
import { Watch } from './watch.ts';

/** Reads the configuration; a missing or wrong one is the same problem however often it starts again. */
function settingsOf(dataDir: string): Settings {
  let settings: Settings | undefined;
  try {
    settings = readSettings(dataDir);
  } catch (e) {
    throw new SetupError((e as Error).message);
  }
  if (!settings)
    throw new SetupError(
      tr`The data directory ${dataDir} is not configured yet. Run team-harness to complete the setup wizard.`,
    );
  const odd = unknownSettings(dataDir);
  if (odd.length)
    console.warn(
      tr`[Settings] The following fields in config.json are not recognized and have no effect: ${odd.join(tr`, `)}`,
    );
  return settings;
}

export interface BrainOptions {
  state: State;
  /** Who is speaking in the terminal channel. */
  user: string;
}

const withResumed = (a: Alarm, extra: string): Alarm =>
  extra ? { ...a, lines: [...(a.lines ?? [a.line]), extra] } : a;

export async function runBrain({ state, user }: BrainOptions) {
  const { dataDir, db, secrets } = state;
  const settings = settingsOf(dataDir);
  leaveDesktop(process.env, directVars(settings));
  if (settings.channel === 'feishu') await claimRun(db);
  // The session layer says in the thread who can approve a request; it is built below, before anything comes in.
  let sessions: SessionManager | undefined;
  let watch: Watch | undefined;
  let accounts: AccountCards | undefined;
  let using: Using | undefined;
  const alarms: Alarm[] = [];
  const later: Later = {
    alarm: (a) => alarms.push(withResumed(a, a.resumed ? (sessions?.resumed() ?? '').trim() : '')),
    announce: (...ticket) => sessions?.announce(...ticket),
    press: (...click) => using?.computers?.press(...click) ?? accounts?.press(...click) ?? watch?.press(...click),
    tell: async (...card) => !!(await sessions?.tell(...card)),
    settle: async (card) => sessions?.settle(card),
    docs: async (into) => using?.harness?.repo.docs(into),
  };
  const refreshed = () => watch?.refreshed();
  const seats = await openSeats(state, later);
  const computers = openComputers(state, everyBot(settings), later);
  const generation = await seats.open(settings, computers);
  generation.use();
  const harness = settings.harness ? await openHarness(state, settings.harness, refreshed) : undefined;
  const names = new AccessHistory(db);
  const channel = createChannel(settings, { secrets, user, nameOf: (bot) => names.nameOf(`bot:${bot}`) });
  // When someone opens the web page, the session layer has been built.
  const taskPage = taskPageFor(state, settings, channel, () => (sessions as SessionManager).inbox);
  // Always taken from here when needed: this is what is replaced when the configuration changes (reload.ts).
  const now: Using = { settings, generation, harness, computers, taskPage };
  using = now;
  sessions = new SessionManager({
    ...{ ...seats, db, dataDir, channel, taskPage, version: Versions.running },
    ...{ crew: generation, book: harness?.book, requests: (key) => now.generation.requests(key) },
    ...{ pushed: hasPushed.bind(null, dataDir), keep: keeper(state, now) },
    ...{ ...hurried(), background: await background(state, () => now.settings) },
    ...{ log: logTo(tr`Sessions`), keepReport: new ProblemReports(state).keep },
  });

  accounts = accountCards(state, now, sessions, channel.name);
  const { tell: send, settle: replace, opened, local: clicked } = sessions;
  watch = new Watch({
    ...{ harness: () => now.harness, problems: problemWatch(state, sessions, channel.name) },
    ...{ db, accounts, alarms, secrets, loginEveryMs: hurried().lookEveryMs },
    ...{ channel: channel.name, send, replace, opened, met: metBy(clicked), log: logTo(tr`Administration`) },
  });
  const stops: (() => unknown)[] = [keepModel(state, now)];
  await channel.start(sessions.handlers);
  computers?.open();
  await sessions.recover();
  taskPage?.open();
  watch.start();
  const { snapshots, projects } = seats;
  stops.push(
    keepEnvironment(snapshots, async () => now.harness?.repo.setup(), logTo(tr`Environment`)),
    keepRecycling({ dataDir, sessions, snapshots, projects, may: mayRecycle(dataDir, now) }),
    followLocalClicks(db, clicked, logTo(tr`Console`)),
  );
  harness?.follow(later.alarm);
  const reload = new Reload({ state, using: now, seats, channel, sessions, later, refreshed });
  await reload.start();
  stops.push(startPulse(db, channel.online, channel.offline));
  greet(state);

  let stopping = false;
  const shutdown = async (code: number) => {
    if (stopping) return;
    stopping = true;
    sessions?.stop();
    watch?.stop();
    for (const stop of stops) await stop();
    await channel.stop();
    await reload.stop();
    // On exit the IPC channels close with it, and each runner cleans up the processes it started (INV-09).
    await seats.close();
    db.close();
    process.exit(code);
  };
  process.on('SIGINT', () => void shutdown(130));
  process.on('SIGTERM', () => void shutdown(143));
  // After the end of input (such as a finished pipe), waits for the queued commands before exiting.
  await channel.closed;
  await sessions.idle();
  await shutdown(0);
}

/** Keeps an eye on the local model while a bot uses one (D-114). */
const keepModel = ({ dataDir, secrets }: State, using: Using) =>
  localModelRun.keepLocal({
    ...{ dataDir, settings: () => using.settings },
    ...{ key: (account) => secrets.get(account), log: logTo(tr`Local model`) },
  });

/**
 * When an account's quota is used up, asks the admins whether to switch; only the admins on this channel get a private
 * message.
 */
const accountCards = ({ db, dataDir }: State, using: Using, cards: SessionManager, channel: string) =>
  new AccountCards({
    ...{ db, dataDir, cards },
    bots: () => using.generation.bots,
    admins: () => new Grants(db, 'brain').admins().filter((p) => p.startsWith(`${channel}:`)),
    refreshMs: hurried().lookEveryMs,
  });

/** Hands the service's problems to an agent once an admin agreed (D-136). */
const problemWatch = (state: State, { tell, settle, assign }: SessionManager, channel: string) =>
  new ProblemWatch({ state, channel, tell, settle, assign });

/** How the old conversation is kept when a thread gets a new session. */
const keeper =
  (state: State, using: Using): NonNullable<SessionManagerOptions['keep']> =>
  ({ agent, threadKey, sessionKey, agentSessionId: sessionId }, bot) =>
    keepRecord(
      {
        dataDir: state.dataDir,
        agent: agent as AgentName,
        direct: sessionRunOf(state, using.settings, bot, sessionKey),
      },
      { threadKey, sessionKey, sessionId },
    );

/**
 * Whether the working directory of a long idle thread may be moved away: in direct mode only those the service created.
 */
const mayRecycle = (dataDir: string, using: Using) => (key: string, bot: string | undefined) => {
  const own = directRunOf(dataDir, using.settings, bot);
  return !own || (!own.dir && isOurs(dataDir, key));
};

/** For tests: no need to wait a minute before it looks or retries. */
const hurried = () => ({
  lookEveryMs: Number(process.env.TH_LOOK_MS) || undefined,
  retryAfterMs: process.env.TH_RETRY_MS?.split(',').map(Number),
});

function greet({ dataDir, db, secrets }: State) {
  const admins = new Grants(db, 'brain').admins();
  const none = tr`not set; run team-harness and choose them under "Members"`;
  console.info(
    tr`Team Harness has started (PID ${process.pid}, data directory ${dataDir}). Admins: ${admins.join(tr`, `) || none}.`,
  );
  for (const k of secrets.list()) {
    const warning = expiryWarning(k);
    if (warning) console.warn(`⚠ ${warning}`);
  }
}
