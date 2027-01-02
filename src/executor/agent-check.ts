// For checks: whether the agent on this machine works. In direct mode it really answers one question, which also checks
// the login.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { tr } from '../lang/index.ts';
import type { AgentName } from './agent.ts';
import { askAntigravity } from './antigravity-models.ts';
import { ClaudePlan } from './claude-plan.ts';
import { PlanSpent, type Spent } from './plan.ts';
import { bundledClaude, findProgram, installOf, lineArgs, PROGRAMS, type Program } from './programs.ts';
import { CLAUDE_NO_TELEMETRY, machineEnv, ownClaudeEnv } from './turn-env.ts';

export interface AgentProblem {
  text: string;
  fix?: string;
  /** Installing or switching to this one fixes it: an npm package, or the official install command. */
  install?: { name: string } & ({ spec: string } | { script: string });
  /** It works; only the plan's quota is used up (D-104). */
  spent?: Spent;
  /** Google requires browser verification that Antigravity's ACP mode cannot trigger. */
  needVerify?: true;
}

const missing = (text: string, { title: name, spec, script = '' }: Program): AgentProblem => ({
  text,
  fix: installOf({ spec, script }),
  install: spec ? { name, spec } : { name, script },
});

/**
 * Which one to check. home: a separate login (D-78, D-92). proxy: the service's splitter, used for the question (D-77).
 */
export interface Which {
  home?: string | undefined;
  proxy?: string | undefined;
  /** A specific model; without it, the agent's own settings apply. */
  model?: string | undefined;
  /** Thinking effort; without it, the agent's own settings apply (D-104). */
  effort?: string | undefined;
}

/** Only to see whether it gets through: send no statistics and do not retry over and over. */
const CHECKING = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_MAX_RETRIES: '1' };

/** The same messages as in a task, one per line: only these show that the quota is used up and when it comes back. */
const AS_JSON = ['--output-format', 'stream-json', '--verbose'];

/**
 * Finds in Claude Code's output why it did not answer; does nothing if there is no reason. Its stderr may only have
 * warnings unrelated to this failure.
 */
function readFailure(stdout: string) {
  const plan = new ClaudePlan();
  for (const l of stdout.split('\n')) {
    let m: SDKMessage;
    try {
      m = JSON.parse(l);
    } catch {
      continue;
    }
    plan.read(m);
    if (m.type !== 'result' || !m.is_error) continue;
    const spent = m.subtype === 'success' ? plan.spent(m.api_error_status) : undefined;
    if (spent) throw new PlanSpent(spent);
    throw new Error(m.subtype === 'success' ? m.result : m.errors.join(tr`. `));
  }
}

/**
 * Really asks the model one question. Through the splitter it only sees the model request. A separate login is asked in
 * its own directory, so that settings of other projects in the current directory do not matter.
 */
async function askOnce(name: AgentName, file: string, which: Which): Promise<void> {
  if (name === 'antigravity') return askAntigravity(which);
  const { home, proxy, model, effort } = which;
  const env = {
    ...(home ? ownClaudeEnv(home, proxy) : machineEnv(proxy)),
    ...(name === 'claude-code' ? CLAUDE_NO_TELEMETRY : {}),
    ...(proxy ? CHECKING : {}),
  };
  const line = lineArgs(name === 'claude-code' ? proxy : undefined);
  const args = [
    ...['-p', 'Reply with only: ok'],
    ...(model ? ['--model', model] : []),
    ...(effort ? [name === 'pi' ? '--thinking' : '--effort', effort] : []),
    ...(name === 'claude-code' ? AS_JSON : []),
    ...line.args,
  ];
  try {
    const asking = promisify(execFile)(file, args, {
      timeout: 120_000,
      env,
      ...(home ? { cwd: home } : {}),
    });
    asking.child.stdin?.end();
    await asking;
  } catch (e) {
    if (name === 'claude-code') readFailure((e as { stdout?: string }).stdout ?? '');
    throw e;
  } finally {
    line.remove();
  }
}

function problemOf(name: AgentName, command: string, home: string | undefined, e: unknown): AgentProblem {
  if (e instanceof PlanSpent) return { text: e.message, spent: e.spent };
  const { stderr, stdout, message } = e as Error & { stderr?: string; stdout?: string };
  const why = (stderr?.trim() || stdout?.trim() || message).slice(0, 300);
  if (name === 'antigravity' && /^verification required\b/i.test(why)) {
    return {
      text: tr`This Google account requires verification before Antigravity can use it`,
      fix: tr`Sign in to this Google account in the Antigravity app (or interactive CLI) and send a message to trigger browser verification, then try again; signing in again here does not trigger it`,
      needVerify: true,
    };
  }
  return {
    text: tr`Cannot use ${command}: ${why}`,
    fix: home ? tr`Sign in again under "Model accounts"` : tr`Run ${command} as the current user and sign in`,
  };
}

/**
 * Whether the agent on this machine works. ask: in direct mode, really ask the model a question, which also checks the
 * login. Returns the version, or what is wrong.
 */
export async function checkAgent(
  name: AgentName,
  ask: boolean,
  which: Which = {},
): Promise<{ version: string } | AgentProblem> {
  const program = PROGRAMS[name];
  const { command, title, tried } = program;
  const { home } = which;
  const run = promisify(execFile);
  // A separate Claude Code login uses the copy that ships with this program; everything else has to be installed on the
  // machine.
  const own = home && name === 'claude-code' ? home : undefined;
  const file = own ? bundledClaude() : findProgram(program);
  const env = {
    ...(own ? ownClaudeEnv(own) : machineEnv()),
    ...(name === 'claude-code' ? CLAUDE_NO_TELEMETRY : {}),
  };
  if (!file) return missing(tr`The program ${command} was not found`, program);
  try {
    const { stdout } = await run(file, ['--version'], { timeout: 30_000, env });
    const version = stdout.trim().split('\n')[0] ?? '';
    const [, major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(version) ?? []).map(Number);
    if (tried && (major !== tried.major || minor < tried.minor)) {
      return missing(
        tr`${title} ${version} is not supported. Version ${tried.major}.${tried.minor} or a later ${tried.major}.x is required`,
        program.update ? { ...program, script: program.update } : program,
      );
    }
    if (ask) await askOnce(name, file, which);
    return { version };
  } catch (e) {
    return problemOf(name, command, home, e);
  }
}
