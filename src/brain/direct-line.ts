// The network line in direct mode (D-77): opens the splitter, has the agent use it for network access, and checks that
// it really does.
// There is no boundary here that the kernel enforces; all that can be seen is whether model requests reached the
// splitter. In every turn it looks as soon as the agent has answered something, and stops on the spot if nothing came
// (D-104).
// It does not ask the model just to check; it only really asks when someone clicks Verify or Enable.
import type { LineSettings } from '../config/index.ts';
import type { Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { type AgentProblem, accountHome, checkAgent } from '../executor/index.ts';
import {
  GOOGLE,
  isStats,
  type LineGuard,
  type Splitter,
  type SplitterOptions,
  sameProvider,
  startSplitter,
} from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { DirectSettings } from './direct.ts';
import { type Alarm, guardOf, type LineReports, type OnCheck, openLine, providerDomains } from './line.ts';
import { sayingWhy } from './line-turn.ts';
import { agentCheck } from './repairs.ts';
import type { State } from './state.ts';

/** The half of the splitter that has nothing to do with the line (direct-team.ts). */
export type TeamSide = Pick<SplitterOptions, 'team' | 'env'>;

/** The name the self-check uses when it connects to the splitter. */
const CHECK = 'check';
const BYPASS = tr`The agent's model requests did not go through the network line`;
const FIX = tr`This may be due to settings imposed by an organization, a custom model address, or a provider domain that is not on the list. Check the agent's settings or add the domain under "Network line" in the admin console, then test and enable it again`;

/**
 * The line's exit is fine but the model did not answer: not signed in, login expired, or quota used up; nothing to do
 * with the line.
 */
export class ModelError extends Error {
  readonly problem: AgentProblem;
  constructor(problem: AgentProblem) {
    super(agentCheck(problem).text);
    this.problem = problem;
  }
}

/** An open line and its splitter. The splitter only lets traffic through once the exit has been checked. */
export interface Split {
  splitter: Splitter;
  guard: LineGuard;
  /** Why it last failed to connect through the line. */
  problem(): Error | undefined;
  close(): void;
}

interface SplitOptions {
  password?: string | undefined;
  /**
   * Only given when the service itself uses it: records the state and notifies the admins. The self-check and the web
   * pages, which open one temporarily, do not give it, so as not to mix with what the service writes.
   */
  onCheck?: OnCheck;
  /** Connected systems get the team's credentials here (D-86); again only given when the service itself uses it. */
  team?: TeamSide | undefined;
  /** All bots sharing this line; if not given, just this one. */
  sharing?: DirectSettings[];
}

/**
 * The provider domains this bot has to reach: they go through the line even if an admin edited the list and left them
 * out.
 */
const needed = ({ agent, direct }: DirectSettings) =>
  agent === 'antigravity' ? GOOGLE : direct.account ? sameProvider('https://claude.ai') : [];

export async function openSplit(
  state: State,
  settings: DirectSettings,
  line: LineSettings,
  o: SplitOptions & { everything?: boolean } = {},
): Promise<Split> {
  const open = await openLine(state, { line, direct: true, password: o.password });
  const guard = guardOf(settings, line, open.send, o.onCheck);
  const must = (o.sharing ?? [settings]).flatMap(needed);
  let problem: Error | undefined;
  const noted = (e: Error) => {
    problem = e;
    throw e;
  };
  const splitter = await startSplitter({
    line: {
      dial: (host, port) =>
        open.dial(host, port).catch((e: Error) => {
          if (!isStats(host)) guard.failed();
          return noted(e);
        }),
      ready: () => guard.ready().catch(noted),
      heard: () => guard.worked(),
      domains: o.everything ? 'all' : [...providerDomains(settings, line), ...must],
    },
    env: () => process.env,
    ...o.team,
  });
  return {
    splitter,
    guard,
    problem: () => problem,
    close() {
      guard.stop();
      splitter.close();
      open.close();
    },
  };
}

/**
 * Really has the agent answer something through the line, to see whether the request reaches the splitter. Only used
 * when someone verifies the configuration, enables the line or runs the self-check.
 */
export async function askThroughLine(
  { dataDir }: State,
  { agent, direct }: DirectSettings,
  { splitter, guard, problem }: Split,
): Promise<void> {
  await guard.ready();
  const before = problem();
  const r = await checkAgent(agent ?? 'claude-code', true, {
    home: direct.account && accountHome(dataDir, direct.account),
    proxy: splitter.url(CHECK),
    model: direct.model,
    effort: direct.effort,
  });
  const used = splitter.used(CHECK);
  if (!('version' in r)) {
    const line = problem();
    // An agent that is not signed in sends no request. It is checked once more after signing in.
    const login = /not logged in|run \/login/i.test(r.text);
    if (line && line !== before) throw line;
    throw used || login ? new ModelError(r) : new Error(r.text);
  }
  if (!used) throw new Error(tr`${tr`${BYPASS}. ${FIX}`}.`);
}

/** The model has already answered. */
const answered = (e: TurnEvent): boolean =>
  e.type === 'reply' ||
  e.type === 'asked' ||
  (e.type === 'writing' && e.text !== '') ||
  (e.type === 'progress' && e.steps.length > 0) ||
  (e.type === 'ended' && e.outcome === 'ok');

/**
 * Watches the events of a turn: the model has answered but its request never reached the splitter. Reported once; false
 * after that.
 */
function missing(splitter: Splitter, who: string) {
  let looked = false;
  return (e: TurnEvent): boolean => {
    if (looked || !answered(e)) return false;
    looked = true;
    return !splitter.used(who);
  };
}

const failed = (sessionId: string | undefined, error: string): TurnEvent => ({
  ...{ type: 'ended', sessionId, outcome: 'error', error, said: error.slice(0, 300) },
});

/**
 * How a direct-mode bot uses an open line; several of them share one and each checks its own agent (D-88). The line is
 * looked at before every turn.
 */
export function overLine(
  { splitter, guard }: Split,
  inner: Executor,
  { note }: Pick<LineReports, 'note'>,
  tell: (a: Alarm) => void,
) {
  let bypassed: string | undefined;

  function bypass(turnId: number) {
    bypassed = tr`${BYPASS}, so no new tasks are accepted. Contact an admin`;
    console.error(tr`[Network line] Task ${turnId}: ${BYPASS}, so no new tasks are accepted`);
    // One that has been replaced does not affect new tasks, so the admins need not know.
    if (!note({ stopped: true, problem: BYPASS })) return;
    tell({ bad: true, title: tr`${BYPASS}, so no new tasks are accepted`, line: tr`${FIX}.` });
  }

  async function* runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
    const problem = bypassed ?? (await guard.ready().catch((e: Error) => e.message));
    if (problem) return yield failed(req.resume, problem);
    const who = `t${req.turnId}`;
    const missed = missing(splitter, who);
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, ...(req.signal ? [req.signal] : [])]);
    for await (const e of sayingWhy(inner.runTurn({ ...req, signal }), () => splitter.trouble(who))) {
      if (e.type === 'ended') note({ direct: splitter.direct() });
      if (missed(e)) {
        bypass(req.turnId);
        stop.abort();
      }
      if (!stop.signal.aborted) yield e;
      else if (e.type === 'ended') yield failed(e.sessionId, bypassed ?? BYPASS);
    }
    splitter.done(who);
  }
  return { ...inner, runTurn } satisfies Executor;
}
