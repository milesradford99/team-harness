// Direct-mode bots (D-63): they use the agent installed on the machine with its own login and settings, without a
// sandbox or approvals, and only people on the list may use them.
// What the team provides is the same as in the sandbox (team.ts), plus the machine's own (D-86).
// The agent runs as the same operating system user as the service and can read its data directory, and therefore the
// credentials used by bots in the sandbox (D-78, D-88):
// the maintainer knows and accepts this, and the pages say so before switching or adding one. It does not start if
// there is another data directory in sandbox mode under the same user.
import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { Computers } from '../computers/index.ts';
import {
  AGENT_NAMES,
  anySandboxed,
  type Bot,
  type Check,
  DEFAULT_SETUP,
  directOf,
  everyBot,
  type LineSettings,
  LOCAL,
  type OwnSettings,
  readSettings,
  type Settings,
} from '../config/index.ts';
import type { Executor, RepoShelf, ResourceRef } from '../contracts/index.ts';
import { type AgentProblem, accountHome, checkAgent, createExecutor, type Own, sdkUsage } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import type { Seat } from '../session/index.ts';
import { pickOf } from './account-pick.ts';
import { sessionAccount } from './account-state.ts';
import { switching } from './account-switch.ts';
import { askThroughLine, ModelError, openSplit, overLine, type TeamSide } from './direct-line.ts';
import type { DirectBase } from './direct-team.ts';
import type { LineReports } from './line.ts';
import { checkLogin, claudeAccounts } from './own-login.ts';
import { agentCheck } from './repairs.ts';
import type { Later } from './sandboxed.ts';
import { DEFAULT_DATA_DIR, SetupError, type State } from './state.ts';
import type { Side } from './team.ts';

export type DirectSettings = OwnSettings & { direct: NonNullable<Settings['direct']> };
export const isDirect = (s: OwnSettings): s is DirectSettings => s.direct !== undefined;

/** In which directory it works, and whether it uses the machine's login or a separately signed-in account. */
export const directRun = (
  dataDir: string,
  { dir, model, effort, context, account, accountTools }: DirectSettings['direct'],
): Own => ({
  ...(dir === undefined ? {} : { dir }),
  ...(model === undefined ? {} : { model }),
  ...(effort === undefined ? {} : { effort }),
  ...(context === undefined ? {} : { context }),
  ...(account ? { home: accountHome(dataDir, account) } : {}),
  ...(accountTools === undefined ? {} : { accountTools }),
});

/** How the bot with this number runs in direct mode; undefined if it is in the sandbox or was deleted. */
export function directRunOf(dataDir: string, s: Settings | undefined, bot: string | undefined): Own | undefined {
  const direct = directOf(s, bot);
  return direct && directRun(dataDir, direct);
}

/**
 * Which of the bot's accounts this session uses now: after a switch (D-105) the conversation is in the one it moved to.
 */
export function accountAt(db: DatabaseSync, bot: Pick<Bot, 'id' | 'settings'> | undefined, sessionKey: string) {
  const first = bot?.settings.direct?.account;
  return (bot && pickOf(db, bot) && sessionAccount(db, sessionKey)) ?? first;
}

/** Where this session runs, to find its conversation. */
export function sessionRunOf(
  { dataDir, db }: State,
  s: Settings | undefined,
  bot: string | undefined,
  sessionKey: string,
) {
  const direct = directOf(s, bot);
  const account = accountAt(db, s && everyBot(s).find((b) => b.id === bot), sessionKey);
  return direct && directRun(dataDir, { ...direct, ...(account ? { account } : {}) });
}

/** The directories of all accounts of this bot: an earlier conversation stays in the one it was in (D-105, D-130). */
export function homesOf(dataDir: string, s: Settings | undefined, bot: string | undefined): string[] {
  const { account, spares = [] } = directOf(s, bot) ?? {};
  return [...(account ? [account] : []), ...spares].map((id) => accountHome(dataDir, id));
}

/** The working directory is gone. */
function directProblem({ direct }: DirectSettings): Check | undefined {
  if (!direct.dir || statSync(direct.dir, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const fix = tr`Create this directory, or change the working directory under the bot's "Advanced settings"`;
  return { level: 'fail', text: tr`The working directory ${direct.dir} does not exist`, fix, at: 'bot' };
}

/**
 * There is another data directory with a sandbox under the same user: like having both kinds of bots in one service
 * (D-88), it explains the consequences but does not stop it.
 */
function besideSandbox({ dataDir }: State): Check[] {
  if (DEFAULT_DATA_DIR === dataDir) return [];
  let other: Settings | undefined;
  try {
    other = readSettings(DEFAULT_DATA_DIR);
  } catch {}
  if (!other || !anySandboxed(other)) return [];
  const text = tr`The current user already has a data directory in sandbox mode (${DEFAULT_DATA_DIR}). Agents in direct mode can read the credentials in it`;
  return [{ level: 'warn', text, fix: tr`To keep them apart, install as another user` }];
}

interface Checking {
  /** Really has the agent answer something, which uses quota; the default is yes. */
  ask?: boolean;
  /** An ISP password that was not saved yet. */
  password?: string | undefined;
}

/**
 * The agent cannot be used: if the account's login no longer works, sign in again; if a network line is set up but
 * turned off for this bot, say so; anything else is changed on the bot's page.
 */
function unusable(problem: AgentProblem, account: string | undefined, offLine: boolean): Check {
  const c = agentCheck(problem);
  if (c.repair || problem.needVerify) return c;
  if (offLine && !problem.spent) {
    const fix = account
      ? tr`The network line is turned off for this bot. Turn it on, or sign in again under "Model accounts"`
      : tr`The network line is turned off for this bot. Turn it on, or sign in again as the current user`;
    return { ...c, fix, at: 'bot' };
  }
  return account && !problem.spent ? { ...c, at: 'account', who: account } : { ...c, at: 'bot' };
}

/** Whether the agent on this machine works; this checks the login as well. */
export async function checkDirect(
  state: State,
  settings: DirectSettings,
  { ask = true, password }: Checking = {},
): Promise<Check[]> {
  const agent = settings.agent ?? 'claude-code';
  const problem = directProblem(settings);
  const { line } = settings;
  const { home, model, effort } = directRun(state.dataDir, settings.direct);
  const first: Check[] = problem
    ? [problem]
    : [
        ...besideSandbox(state),
        {
          level: 'warn',
          text: tr`Direct mode has no sandbox and no approvals. Authorized members can have the agent do anything the current user is allowed to do`,
        },
      ];
  const { account, spares = [] } = settings.direct;
  const login = account ? [await checkLogin(state, account, { settings, password })] : [];
  // If a backup account is not signed in the bot still works; it just cannot switch to it when needed.
  for (const id of spares) {
    const { level, text, ...handle } = await checkLogin(state, id, { settings, password });
    const name = readSettings(state.dataDir)?.accounts?.[id]?.name ?? id;
    if (level !== 'ok') login.push({ level: 'warn', text: tr`Backup account "${name}": ${text}`, ...handle });
  }
  if (login.some((c) => c.level === 'fail')) return [...first, ...login];
  const offLine = !line && readSettings(state.dataDir)?.line !== undefined;
  const r = await checkAgent(agent, ask && !line, { home, model, effort });
  return [
    ...first,
    ...login,
    'version' in r
      ? {
          level: 'ok',
          text: `${AGENT_NAMES[agent]} ${r.version} ${ask ? tr`verified` : tr`installed`}${model ? tr`, model ${model}` : ''}`,
        }
      : unusable(r, account, offLine),
    ...(line && ask ? [await checkThroughLine(state, settings, line, password)] : []),
  ];
}

/**
 * With a network line enabled, it is asked through the line; it must not be tried from this machine's own address
 * (D-77).
 */
async function checkThroughLine(
  state: State,
  settings: DirectSettings,
  line: LineSettings,
  password?: string,
): Promise<Check> {
  try {
    const open = await openSplit(state, settings, line, { password });
    await askThroughLine(state, settings, open).finally(open.close);
    return {
      level: 'ok',
      text: tr`The agent connects through the network line; exit ${line.exit.ip} (${line.exit.region})`,
    };
  } catch (e) {
    // If the request reached the provider the line is fine, so people are not told to change it.
    if (e instanceof ModelError) return agentCheck(e.problem);
    return {
      level: 'fail',
      text: (e as Error).message,
      fix: tr`Test and enable it again under "Network line" in the admin console`,
    };
  }
}

type DirectBot = Bot & { settings: DirectSettings };
export const isDirectBot = (b: Bot): b is DirectBot => isDirect(b.settings);

const problemText = (settings: DirectSettings) => {
  const p = directProblem(settings);
  return p && tr`${p.text}. ${p.fix}`;
};

/** If its own configuration is wrong, every task explains why; other bots are not affected. */
const checked = (inner: Executor, problem: () => string | undefined): Executor => ({
  ...inner,
  async *runTurn(req) {
    const error = problem();
    if (error) yield { type: 'ended', sessionId: req.resume, outcome: 'error', error, said: error };
    else yield* inner.runTurn(req);
  },
});

/** Direct-mode bots that use the line share one. */
async function sharedLine(state: State, bots: DirectBot[], side: TeamSide, reports: LineReports) {
  const sharing = bots.map((b) => b.settings);
  const [first] = sharing;
  const names = bots.map((b) => b.name ?? tr`the default bot`);
  return (
    first?.line && openSplit(state, first, first.line, { onCheck: reports.check('direct', names), team: side, sharing })
  );
}

export async function direct(
  state: State,
  bots: DirectBot[],
  { inside, creds, plain }: DirectBase,
  { alarm, docs }: Later,
  computers: Computers | undefined,
  reports: LineReports,
): Promise<Side> {
  const { dataDir } = state;
  for (const c of besideSandbox(state)) console.warn(tr`[Direct mode] ${c.text}. ${c.fix}`);
  const lined = bots.filter((b) => b.settings.line);
  const line = await sharedLine(state, lined, creds.side, reports);
  const close = async () => line?.close();

  // Only looks at the exit and does not ask the model: restarting and changing the configuration use no quota. If the
  // line is down for a while or a login expired, each task says so, and it works again once that is fixed.
  if (line) reports.wake('direct', () => line.guard.wanted());
  await line?.guard.check();

  async function seat(bot: DirectBot): Promise<Seat> {
    const { id, name, settings } = bot;
    const problem = () => problemText(settings);
    const through = settings.line && line;
    const { splitter } = through ?? { splitter: plain };
    const wrong = problem();
    if (wrong && !id) throw new SetupError(wrong);
    if (wrong) console.error(tr`Bot "${name}": ${wrong}`);
    /** One per account; everything else is the same. */
    const open = (account: string | undefined) => {
      const run = directRun(dataDir, { ...settings.direct, ...(account ? { account } : {}) });
      const executor = createExecutor({
        ...{ dataDir, agent: settings.agent ?? 'claude-code' },
        ...{ snapshots: inside.snapshots, projectsUrl: inside.projectsUrl, computers },
        run: { direct: { ...run, team: creds.access(splitter), line: !!through } },
        ...(settings.harness ? { harness: { url: settings.harness, docs, defaultSetup: DEFAULT_SETUP } } : {}),
      });
      const counted = creds.counted(executor);
      return through ? overLine(through, counted, reports, alarm) : counted;
    };
    const { account, model } = settings.direct;
    const pick = pickOf(state.db, bot);
    const known = () => claudeAccounts(readSettings(dataDir)?.accounts).map(([x]) => x);
    const executor = pick
      ? switching({ dataDir, db: state.db, agent: 'claude-code', pick, model, known, open })
      : open(account);
    const own = (refs: ResourceRef[]) => refs.filter((r) => r.system === LOCAL);
    const local: RepoShelf = {
      prepare: (refs) => inside.shelf.prepare(own(refs)),
      list: (refs, had) => inside.shelf.list(own(refs), had),
    };
    return {
      executor: checked(executor, problem),
      // If it works in a chosen directory, people place repositories from code platforms there themselves; it only gets
      // projects without a remote.
      shelf: settings.direct.dir ? local : inside.shelf,
      computers,
      accounts: pick,
    };
  }

  try {
    const seats = new Map<string | undefined, Seat>();
    for (const b of bots) seats.set(b.id, await seat(b));
    return {
      ...{ seats, close },
      requests: (sessionKey) => sdkUsage(dataDir, sessionKey).reduce((n, u) => n + u.requests, 0),
    };
  } catch (e) {
    await close();
    throw e;
  }
}
