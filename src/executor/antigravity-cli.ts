// agy, the official command line of Google Antigravity: how to start it and how to open a session (D-92). It is used in
// ACP mode, https://antigravity.google/docs/cli/acp. The driver (antigravity.ts), login (antigravity-login.ts), checks
// and model list (antigravity-models.ts) and quota (antigravity-plan.ts) all start here.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { tr } from '../lang/index.ts';
import { Acp, AcpError, type AcpHandlers } from './acp.ts';
import { needProgram } from './programs.ts';
import { machineEnv, ownAntigravityEnv } from './turn-env.ts';

/**
 * A separate login keeps settings, transcripts and credentials in its own directory; without one, the machine's own is
 * used.
 */
export const antigravityArgs = (home: string | undefined): string[] => [
  'acp',
  ...(home ? [`--gemini-dir=${home}`] : []),
];

/** Something that can be chosen in a session, such as the model or the thinking effort. */
interface ConfigOption {
  id: string;
  currentValue?: string;
  options?: { value: string; name: string }[];
}

export interface AntigravitySession {
  sessionId: string;
  configOptions?: ConfigOption[];
  models?: { availableModels?: { modelId: string; name: string }[]; currentModelId?: string };
  _meta?: { antigravity?: { tier?: { name?: string } } };
}

/** The error code it answers with when it is not signed in (ACP's auth_required). */
const NO_LOGIN = -32000;
/** Error messages start with this; the service recognizes login problems by it (progress.ts). */
const NOT_LOGGED_IN = 'Not logged in';
export const isLoggedOut = (e: unknown) => (e as Error).message.startsWith(NOT_LOGGED_IN);

/** Greetings are done. It only gives the model the tool for asking questions if forms can be shown. */
export const hello = (acp: Acp) =>
  acp.call('initialize', {
    protocolVersion: 1,
    clientCapabilities: { elicitation: { form: {} } },
    clientInfo: { name: 'team-harness', version: '1' },
  });

/** Opens a session, or continues an earlier one. */
export async function openSession(
  acp: Acp,
  params: Record<string, unknown>,
  resume?: string | undefined,
): Promise<AntigravitySession> {
  try {
    if (!resume) return await acp.call('session/new', params);
    return { ...(await acp.call<object>('session/resume', { ...params, sessionId: resume })), sessionId: resume };
  } catch (e) {
    if (!(e instanceof AcpError)) throw e;
    if (e.code === NO_LOGIN) throw new Error(tr`${NOT_LOGGED_IN}: Antigravity needs you to sign in`);
    // resume.ts looks for this sentence and continues in a new session.
    if (resume && /session/i.test(e.message)) throw new Error(`No conversation found: ${e.message}`);
    throw e;
  }
}

/** When the login has been revoked or Google cannot be reached, a session still opens, only without any models. */
export function needModels({ models }: AntigravitySession) {
  if (!models?.availableModels?.length)
    throw new Error(tr`Antigravity returned no available models. Check the network, or sign in again`);
}

/**
 * Its error messages are mixed in with the answers, each a message of its own with a newline before and after the
 * marker (seen in 1.6.4 for 400, 401, 403 and certificate errors). No other field tells them apart.
 */
const TROUBLE = /^\n⚠ ([\s\S]+)\n$/;
export const troubleIn = (text: string): string | undefined => TROUBLE.exec(text)?.[1]?.trim();

export interface AskOptions {
  home?: string | undefined;
  proxy?: string | undefined;
  /** The directory to ask in; by default its own, so that settings of other projects do not matter. */
  dir?: string | undefined;
  limitMs?: number;
}

/** Starts a process, asks a few things and closes it; not a turn of a task. */
export async function withAntigravity<T>(
  { home, proxy, dir, limitMs = 30_000 }: AskOptions,
  use: (acp: Acp, cwd: string) => Promise<T>,
  on: AcpHandlers = {},
): Promise<T> {
  if (home) mkdirSync(home, { recursive: true, mode: 0o700 });
  const cwd = dir ?? home ?? tmpdir();
  const env = home ? ownAntigravityEnv(proxy) : machineEnv(proxy);
  const child = spawn(needProgram('antigravity'), antigravityArgs(home), {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const failed = new Promise<never>((_, reject) => child.on('error', reject));
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error(tr`Timed out waiting for Antigravity to answer`)), limitMs);
  const acp = new Acp(child, on);
  const work = async () => {
    await hello(acp);
    return use(acp, cwd);
  };
  try {
    return await Promise.race([work(), failed, late.promise]);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
