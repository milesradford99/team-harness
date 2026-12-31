// team-harness doctor: checks the installation item by item and says how to fix each problem. The setup wizard and the
// admin console use the same checks.
import { FeishuOffice } from '../channels/index.ts';
import {
  anyDirect,
  anySandboxed,
  type Bot,
  type Check,
  checkMachine,
  checkTrunk,
  createHarnessRepo,
  everyBot,
  idleProxy,
  LOCAL_HARNESS,
  LOG_COMMAND,
  readSettings,
  type Settings,
  serviceStatus,
  unknownSettings,
} from '../config/index.ts';
import { checkTools } from '../executor/index.ts';
import { checkSystem, createSystems, Issuers } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, Grants } from '../policy/index.ts';
import { checkBackground } from './background.ts';
import { checkEnvironment } from './environment.ts';
import { loginWarnings } from './key-expiry.ts';
import { expiryWarning } from './keys.ts';
import { checkMode, judge, lookMode } from './model-check.ts';
import { checkOwnRepos, usesOwnLogin } from './own-repos.ts';
import { dataDirProblem, harnessToken, type State } from './state.ts';

const MARK: Record<Check['level'], string> = { ok: '✓', warn: '!', fail: '✗' };

const COLOR: Record<Check['level'], string> = { ok: '32', warn: '33', fail: '31' };
const paint = (text: string, level: Check['level']) =>
  process.stdout.isTTY && !process.env.NO_COLOR ? `\u001b[${COLOR[level]}m${text}\u001b[0m` : text;

/** Prints a group of checks and returns whether there are problems that must be fixed. */
export function show(title: string, checks: Check[]): boolean {
  console.log(title);
  for (const c of checks) {
    console.log(`  ${paint(MARK[c.level], c.level)} ${c.text}`);
    if (c.fix) console.log(tr`    Fix: ${c.fix}`);
  }
  console.log('');
  return checks.some((c) => c.level === 'fail');
}

/** What can be checked before opening the data directory: the machine and where the data directory is. */
export function checkBasics(dataDir: string, sandboxed: boolean): Check[] {
  const problem = dataDirProblem(dataDir);
  return [...checkMachine(sandboxed), ...(problem ? [{ level: 'fail', text: problem } as const] : [])];
}

/** The tools agents need to compile and run tests, each run once in a real sandbox. */
async function checkToolchains({ dataDir }: State): Promise<Check[]> {
  try {
    const tools = await checkTools(dataDir);
    const good = tools.filter((t) => !t.problem).map((t) => t.name);
    const bad = tools.filter((t) => t.problem);
    return [
      ...(good.length ? [{ level: 'ok', text: tr`Available inside the sandbox: ${good.join(tr`, `)}` } as const] : []),
      ...bad.map(
        (t): Check => ({
          level: 'warn',
          text: tr`${t.name} cannot be used inside the sandbox: ${t.problem}`,
          fix: tr`Reinstall it with the system's package manager, then restart the service`,
        }),
      ),
    ];
  } catch (e) {
    const fix = tr`Fix the "sandbox" item first. If the sandbox works, restart the service and check again`;
    return [
      { level: 'fail', text: tr`Cannot check the development tools inside the sandbox: ${(e as Error).message}`, fix },
    ];
  }
}

/** Credentials, permissions, events and callbacks: for each one missing, says what does not work without it. */
async function checkChannel(state: State, { settings: { channel, feishu }, feishuKey }: Bot): Promise<Check[]> {
  if (channel === 'terminal' || !feishu)
    return [{ level: 'ok', text: tr`Using the terminal channel, which is only for trying out` }];
  const appSecret = state.secrets.get(feishuKey);
  const fix = tr`Run team-harness and add it to the "Feishu app" under "Bots"`;
  if (!appSecret) return [{ level: 'fail', text: tr`The Feishu App Secret is not set`, fix, at: 'feishu' }];
  const r = await new FeishuOffice({ ...feishu, appSecret }).report();
  if (r.problem)
    return [{ level: 'fail', text: tr`Cannot connect to Feishu: ${r.problem}`, fix: idleProxy() ?? fix, at: 'feishu' }];
  const lost = r.needs
    .filter((n) => !n.granted)
    .map(
      (n): Check => ({
        level: n.must ? 'fail' : 'warn',
        text: tr`The Feishu app lacks the permission ${n.scope} (${n.what}): ${n.without}`,
        fix,
        at: 'feishu',
      }),
    );
  const off = [
    [r.event, tr`The event for receiving messages is not subscribed, so the bot cannot respond when mentioned`],
    [r.callback, tr`The card callback is not subscribed, so clicking buttons on cards shows an error`],
  ] as const;
  const unsubscribed = off
    .filter(([on]) => on === false)
    .map(([, text]): Check => ({ level: 'fail', text: tr`Feishu: ${text}`, fix, at: 'feishu' }));
  return [
    { level: 'ok', text: tr`The Feishu app is connected${r.bot ? tr`; bot name: ${r.bot}` : ''}` },
    ...lost,
    ...unsubscribed,
  ];
}

export async function checkHarness(state: State, settings: Settings): Promise<Check[]> {
  const url = settings.harness;
  if (!url)
    return [
      {
        level: 'warn',
        text: tr`No Harness repository is configured, so team rules and notes are not available`,
        at: 'harness',
      },
    ];
  const token = harnessToken(state, url);
  const repo = createHarnessRepo({ dataDir: state.dataDir, url, token });
  const problem = await repo.refresh();
  const fix = tr`Check the address of the repository and set a token with read and write access with team-harness key set harness. With a GitHub App, just install the app in that repository; no token is needed`;
  const local = url === LOCAL_HARNESS;
  const reach = local
    ? judge(
        tr`The Harness repository can be read and written; it is kept on this machine`,
        tr`Cannot read the Harness repository`,
        problem,
        tr`Restore the local directory in the data directory from a backup`,
        'harness',
      )
    : judge(
        tr`The Harness repository is connected`,
        tr`Cannot connect to the Harness repository`,
        problem,
        fix,
        'harness',
      );
  if (problem !== undefined) return [reach];
  const { agentsMd } = await repo.rules();
  const empty = tr`The main branch of the Harness repository has no AGENTS.md, so the team rules are empty`;
  const add = tr`Add AGENTS.md with the team rules to the main branch of this repository`;
  const rules: Check[] = agentsMd ? [] : [{ level: 'warn', text: empty, fix: add, at: 'harness' }];
  const environment = checkEnvironment(state.dataDir, await repo.setup(), anySandboxed(settings));
  // One kept on this machine has no branch protection as on a code platform: every push needs access or an admin's
  // approval.
  return [reach, ...rules, ...environment, ...(local ? [] : [await checkTrunk({ url, token: await token() })])];
}

/** Connected systems: whether the credentials were entered, and whether the registered repositories can be fetched. */
async function checkSystems({ db, secrets }: State, direct: boolean): Promise<Check[]> {
  const systems = createSystems(db)
    .list()
    .filter((s) => !s.off);
  const fix = tr`Run team-harness and add it under "External tools"`;
  const none: Check[] = systems.some((s) => s.git)
    ? []
    : [{ level: 'warn', text: tr`No code platform is connected`, fix, at: 'code' }];
  const issuers = new Issuers(secrets.forGateway);
  const checks = systems.map(async (s): Promise<Check[]> => {
    const missing = issuers.missing(s, 'read') ?? issuers.missing(s, 'write');
    if (missing) {
      const fix = `team-harness key set ${missing}`;
      return [{ level: 'fail', text: tr`${s.name} lacks the credential ${missing}`, fix, at: 'key', who: missing }];
    }
    const { good, problems } = await (direct && usesOwnLogin(s) ? checkOwnRepos(s) : checkSystem(s, issuers));
    if (problems.length)
      return problems.map((p) => ({ level: 'fail', text: tr`${s.name}: ${p}`, at: 'system', who: s.name }));
    return [{ level: 'ok', text: `${s.name} ${good}` }];
  });
  return [...none, ...(await Promise.all(checks)).flat()];
}

function checkPeople({ db, secrets }: State, settings: Settings): Check[] {
  const [direct, onlyDirect] = [anyDirect(settings), !anySandboxed(settings)];
  const { nameOf } = new AccessHistory(db);
  const grants = new Grants(db, 'doctor');
  const [admins, users] = [grants.admins().map(nameOf), direct ? grants.users().map(nameOf) : []];
  const nobody = users.length ? tr`other members cannot be authorized in Feishu` : tr`the bot responds to nobody`;
  const out: Check[] = [
    admins.length
      ? { level: 'ok', text: tr`Admins: ${admins.join(tr`, `)}` }
      : {
          level: 'warn',
          text: tr`No admins are set: ${onlyDirect ? nobody : tr`groups cannot be enabled and approval requests cannot be handled`}`,
          fix: tr`Run team-harness and choose them under "Members"`,
          at: 'people',
        },
    ...(users.length
      ? [
          {
            level: 'ok',
            text: tr`Authorized to use${onlyDirect ? '' : tr` direct-mode bots`}: ${users.join(tr`, `)}`,
          } as const,
        ]
      : []),
  ];
  for (const k of secrets.list()) {
    const text = expiryWarning(k);
    if (text) out.push({ level: 'warn', text, fix: `team-harness key set ${k.name}`, at: 'key', who: k.name });
  }
  for (const { name, title: text } of loginWarnings(db, secrets.logins))
    out.push({
      level: 'warn',
      text,
      fix: tr`Run team-harness and sign in again under "External tools"`,
      at: 'login',
      who: name,
    });
  return out;
}

function checkService({ channel }: Settings): Check[] {
  if (channel === 'terminal') return [];
  const status = serviceStatus();
  if (status === undefined) {
    return [
      {
        level: 'warn',
        text: tr`The system service is not installed, so it does not start with the machine`,
        fix: 'team-harness service install',
        at: 'service',
      },
    ];
  }
  if (status === 'active') return [{ level: 'ok', text: tr`The service is running` }];
  return [
    {
      level: 'fail',
      text: tr`The service is not running (${status})`,
      fix: tr`View the log: ${LOG_COMMAND}`,
      at: 'service',
    },
  ];
}

/** With several bots, says which one. The first one has no name. */
const nameIn = (settings: Settings, { name }: Bot) =>
  name ? tr`Bot "${name}": ` : settings.bots?.length ? tr`The first bot: ` : '';

/** The model and Feishu app of one bot. */
async function checkBot(state: State, settings: Settings, bot: Bot, ask: boolean): Promise<Check[]> {
  const list = (await Promise.all([(ask ? checkMode : lookMode)(state, bot), checkChannel(state, bot)])).flat();
  return list.map((c) => ({ ...(bot.id ? { who: bot.id } : {}), ...c, text: `${nameIn(settings, bot)}${c.text}` }));
}

/** Bots for which someone turned the configured line off (D-89). */
function checkLine(settings: Settings): Check[] {
  if (!settings.line) return [];
  return everyBot(settings)
    .filter((b) => !b.settings.line)
    .map((b) => ({
      level: 'ok',
      text: tr`${nameIn(settings, b)}Model requests do not go through the network line; they leave directly from this machine`,
    }));
}

/** All checks once it is configured. ask: really asks every bot's model once, which uses a little quota. */
export async function checkSetup(state: State, ask: boolean): Promise<Check[]> {
  let settings: Settings | undefined;
  try {
    settings = readSettings(state.dataDir);
  } catch (e) {
    return [{ level: 'fail', text: (e as Error).message, fix: tr`Fix this configuration file` }];
  }
  if (!settings) return [{ level: 'fail', text: tr`Not configured yet`, fix: tr`Run team-harness` }];
  const remote = await Promise.all([
    ...everyBot(settings).map((b) => checkBot(state, settings, b, ask)),
    checkHarness(state, settings),
    checkSystems(state, !anySandboxed(settings)),
    anySandboxed(settings) ? checkToolchains(state) : [],
    checkBackground(settings),
  ]);
  const odd = unknownSettings(state.dataDir).map(
    (k): Check => ({
      level: 'warn',
      text: tr`${k} in config.json is not recognized and has no effect`,
      fix: tr`If it is a typo, correct it; if a newer version wrote it, it can stay`,
    }),
  );
  return [...odd, ...remote.flat(), ...checkLine(settings), ...checkPeople(state, settings), ...checkService(settings)];
}
