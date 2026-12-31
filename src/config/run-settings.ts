// How the agent runs: which one, with which model service in the sandbox, or directly (D-63). Each bot has its own
// (D-88).
import { isAbsolute } from 'node:path';
import { tr } from '../lang/index.ts';
import { type Shape, section } from './shape.ts';

export const AGENTS = ['claude-code', 'pi', 'antigravity'] as const;
export type AgentKind = (typeof AGENTS)[number];
export const AGENT_NAMES: Record<AgentKind, string> = {
  'claude-code': 'Claude Code',
  pi: 'Pi',
  antigravity: 'Antigravity',
};
/**
 * The official login must not be used outside its own program, while model requests in the sandbox have to go through
 * the relay, so it can only run directly (D-92).
 */
export const DIRECT_ONLY: readonly AgentKind[] = ['antigravity'];
/** The reason, for people, why an agent can only run directly; missing for those that also work in the sandbox. */
export const whyDirect = (agent: AgentKind | undefined): string | undefined =>
  agent && DIRECT_ONLY.includes(agent)
    ? tr`${AGENT_NAMES[agent]} only supports direct mode: the login of a Google account can only be used by the official program, while in sandbox mode Team Harness forwards the model requests.`
    : undefined;

/** The thinking effort, from low to high (D-104). */
export const EFFORT_NAMES = {
  off: tr`No thinking`,
  minimal: tr`Minimal`,
  low: tr`Low`,
  medium: tr`Medium`,
  high: tr`High`,
  xhigh: tr`Extra high`,
  max: tr`Maximum`,
} as const;
export type Effort = keyof typeof EFFORT_NAMES;
/**
 * Which levels each agent knows. Models of the same agent differ too, so the model's own answer takes precedence where
 * it can be asked (brain/models.ts).
 */
export const AGENT_EFFORTS: Record<AgentKind, readonly Effort[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  antigravity: ['low', 'medium', 'high', 'xhigh', 'max'],
};

/**
 * How many tokens the context window can be set to (D-106): Claude Code accepts nothing smaller, and no model can use
 * anything larger.
 */
export const CONTEXT_MIN = 100_000;
export const CONTEXT_MAX = 1_000_000;

export interface ModelSettings {
  /** Whose API key to use (accounts.ts), which also decides the address. */
  account: string;
  name: string;
  /**
   * Whether it can see images (D-74). Detected and written when the model is set up, and can be changed by hand;
   * treated as no if not given.
   */
  images?: boolean;
  /** The thinking effort; the default of agent and model if not given (D-104). */
  effort?: Effort;
  /**
   * The context window in tokens; the agent compacts automatically when it is nearly full. If not given, at most
   * 400,000; smaller ones are not enlarged (D-106).
   */
  context?: number;
}

/**
 * Uses the agent installed on the machine directly, without sandbox, gateway and approvals; only listed people can use
 * it (D-63).
 */
export interface DirectRun {
  /** Every thread works in this directory, an absolute path; if not given, each thread gets a new directory. */
  dir?: string;
  /**
   * The model, written the way the agent wants it (such as sonnet for Claude Code, anthropic/claude-sonnet-5-5 for Pi,
   * gemini-4-neon-high for Antigravity); the agent's own setting if not given.
   */
  model?: string;
  /** The thinking effort; the agent's own setting if not given (D-104). */
  effort?: Effort;
  /** The context window, the same as model.context (D-106). */
  context?: number;
  /**
   * Which account with its own login to use, independent of the one on the machine (D-78, D-90); if not given, the
   * agent installed on the machine with its login.
   */
  account?: string;
  /**
   * Backup accounts to switch to when the quota is used up, in order (D-105). Model and thinking effort stay the same.
   */
  spares?: string[];
  /** true switches automatically; if not given, admins get a card in private and it only switches when they click. */
  autoSwitch?: boolean;
  /**
   * false leaves out the tools connected to the Claude account on claude.ai; if not given they are included, the same
   * as in Claude Code itself (D-119).
   */
  accountTools?: boolean;
  /**
   * Names of environment variables to take along when installed as a service, such as an ANTHROPIC_API_KEY the agent
   * needs.
   */
  env?: string[];
}

/** There is exactly one of model and direct: with direct, the bot is direct. */
export interface RunSettings {
  agent?: AgentKind;
  model?: ModelSettings;
  direct?: DirectRun;
  /**
   * false does not use the network line and sends directly from this machine; used if not given (D-89). Has no effect
   * if no line is set up.
   */
  useLine?: boolean;
}

function agentOf(value: unknown): AgentKind | undefined {
  const known = AGENTS.find((a) => a === value);
  if (value !== undefined && !known) throw new Error(tr`agent must be one of: ${AGENTS.join(tr`, `)}.`);
  return known;
}

function effortOf(value: unknown, at: string, agent: AgentKind = 'claude-code'): { effort?: Effort } {
  if (value === undefined) return {};
  const known = AGENT_EFFORTS[agent];
  const effort = known.find((e) => e === value);
  if (!effort) throw new Error(tr`${at} must be one of: ${known.join(tr`, `)}. Leave it out to use the default.`);
  return { effort };
}

function contextOf(value: unknown, at: string): { context?: number } {
  if (value === undefined) return {};
  const fits = typeof value === 'number' && Number.isInteger(value) && value >= CONTEXT_MIN && value <= CONTEXT_MAX;
  if (!fits)
    throw new Error(
      tr`${at} must be an integer from ${CONTEXT_MIN} to ${CONTEXT_MAX}. Leave it out to use the default.`,
    );
  return { context: value };
}

function modelSettings(value: unknown, agent: AgentKind | undefined): ModelSettings {
  const m = section(value, 'model', ['account', 'name', 'images', 'effort', 'context']);
  const { account, name, images } = m;
  if (typeof account !== 'string') throw new Error(tr`model.account (the account to use) is missing.`);
  if (typeof name !== 'string' || !name) throw new Error(tr`model.name (the model name) is missing.`);
  if (images !== undefined && typeof images !== 'boolean') throw new Error(tr`model.images must be true or false.`);
  return {
    ...{ account, name, ...(images === undefined ? {} : { images }) },
    ...effortOf(m.effort, 'model.effort', agent),
    ...contextOf(m.context, 'model.context'),
  };
}

/**
 * Backup accounts (D-105): only for Claude Code so far, and the model must be given, because the "default" model may
 * depend on the account. accounts.ts checks whether they are registered.
 */
function sparesOf({ account, model, spares, autoSwitch }: Shape, agent: AgentKind = 'claude-code'): DirectRun {
  if (autoSwitch !== undefined && typeof autoSwitch !== 'boolean')
    throw new Error(tr`direct.autoSwitch must be true or false.`);
  if (spares === undefined) return {};
  if (!Array.isArray(spares) || !spares.every((s) => typeof s === 'string'))
    throw new Error(tr`direct.spares must be a list of account ids.`);
  if (!spares.length) return {};
  if (agent !== 'claude-code')
    throw new Error(tr`${AGENT_NAMES[agent]} does not support backup accounts (direct.spares).`);
  if (!account) throw new Error(tr`direct.account (the preferred account) is required with backup accounts.`);
  if (!model) throw new Error(tr`direct.model (the model name) is required with backup accounts.`);
  if (new Set([account, ...spares]).size <= spares.length)
    throw new Error(tr`direct.spares has the same account twice.`);
  return { spares, ...(autoSwitch ? { autoSwitch } : {}) };
}

function directSettings(value: unknown, agent: AgentKind | undefined): DirectRun {
  const known = ['dir', 'model', 'effort', 'context', 'account', 'spares', 'autoSwitch', 'accountTools', 'env'];
  const d = section(value, 'direct', known);
  const { dir, model, account, spares, autoSwitch, accountTools, env } = d;
  if (dir !== undefined && (typeof dir !== 'string' || !isAbsolute(dir)))
    throw new Error(tr`direct.dir must be an absolute path.`);
  // Used as a command line argument, so it cannot start with -.
  if (model !== undefined && !(typeof model === 'string' && /^[\w@][\w.:/@[\]-]{0,199}$/.test(model))) {
    throw new Error(tr`The format of the model name (direct.model) is wrong; an example is sonnet.`);
  }
  if (account !== undefined && typeof account !== 'string')
    throw new Error(tr`direct.account must be an account id or be left out.`);
  if (account && agent === 'pi')
    throw new Error(tr`direct.account does not support Pi, which always uses the login on this machine.`);
  if (accountTools !== undefined && typeof accountTools !== 'boolean')
    throw new Error(tr`direct.accountTools must be true or false.`);
  const names = Array.isArray(env) && env.every((e) => typeof e === 'string' && /^[A-Za-z_]\w*$/.test(e));
  if (env !== undefined && !names) throw new Error(tr`direct.env must be a list of environment variable names.`);
  return {
    ...(dir ? { dir } : {}),
    ...(model ? { model } : {}),
    ...effortOf(d.effort, 'direct.effort', agent),
    ...contextOf(d.context, 'direct.context'),
    ...(account ? { account } : {}),
    ...sparesOf({ account, model, spares, autoSwitch }, agent),
    ...(accountTools === false ? { accountTools } : {}),
    ...(env ? { env: env as string[] } : {}),
  };
}

/** The first bot is at the top level and the rest are in bots, all with the same checks (D-88). */
export function runSettings({ agent, model, direct, useLine }: Shape): RunSettings {
  const known = agentOf(agent);
  if (useLine !== undefined && typeof useLine !== 'boolean') throw new Error(tr`useLine must be true or false.`);
  const which = { ...(known ? { agent: known } : {}), ...(useLine === false ? { useLine } : {}) };
  if (direct === undefined) {
    const why = whyDirect(known);
    if (why) throw new Error(tr`${why} Add direct to use direct mode, or change agent to claude-code or pi.`);
    return { ...which, model: modelSettings(model, known) };
  }
  if (model !== undefined) throw new Error(tr`A direct bot cannot have model; use direct.model to choose the model.`);
  return { ...which, direct: directSettings(direct, known) };
}
