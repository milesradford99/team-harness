// Starts a Claude Code session, asks a few control messages and closes it, without giving it a task or using model
// quota. Hooks and MCP servers of the machine are not started.
import { tmpdir } from 'node:os';
import { type Query, query } from '@anthropic-ai/claude-agent-sdk';
import { tr } from '../lang/index.ts';
import type { Asking } from './agent-models.ts';
import { NO_REPORTING } from './claude-defaults.ts';
import { bundledClaude, needProgram } from './programs.ts';
import { CLAUDE_NO_TELEMETRY, lineEnv, machineEnv, ownClaudeEnv, ownClaudeSettings } from './turn-env.ts';

const LIMIT_MS = 30_000;

export async function withClaude<T>(
  { home, proxy, model, dir, quiet = CLAUDE_NO_TELEMETRY }: Asking & { quiet?: Record<string, string> },
  use: (session: Query) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  const late = setTimeout(() => abort.abort(), LIMIT_MS);
  const silent = async function* () {
    await new Promise((done) => abort.signal.addEventListener('abort', done, { once: true }));
  };
  const session = query({
    prompt: silent(),
    options: {
      ...(model ? { model } : {}),
      pathToClaudeCodeExecutable: home ? bundledClaude() : needProgram('claude-code'),
      cwd: dir ?? home ?? tmpdir(),
      settingSources: ['user', 'project', 'local'],
      strictMcpConfig: true,
      env: { ...(home ? ownClaudeEnv(home, proxy) : machineEnv(proxy)), ...quiet },
      settings: {
        env: { ...(home ? ownClaudeSettings(home) : {}), ...(proxy ? lineEnv(proxy) : {}), ...quiet },
        ...NO_REPORTING,
        disableAllHooks: true,
      },
      settingsDelivery: 'initialize',
      abortController: abort,
    },
  });
  try {
    return await use(session);
  } catch (e) {
    throw abort.signal.aborted ? new Error(tr`Timed out waiting for Claude Code to answer`) : e;
  } finally {
    clearTimeout(late);
    abort.abort();
    session.close();
  }
}
