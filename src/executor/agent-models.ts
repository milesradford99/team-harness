// Which models the agent can use in direct mode and which one it uses now. The agent itself is asked, without a model
// request. The answer is what it would use at work: the same login, settings and working directory, and the same
// splitter if a network line is on (D-77).
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { tr } from '../lang/index.ts';
import type { AgentName } from './agent.ts';
import type { Which } from './agent-check.ts';
import { antigravityModels } from './antigravity-models.ts';
import { withClaude } from './claude-ask.ts';
import { needProgram } from './programs.ts';
import { machineEnv } from './turn-env.ts';

export interface AgentModel {
  /** As written in the configuration, such as sonnet or anthropic/claude-sonnet-5-5. */
  id: string;
  name: string;
  /** The thinking efforts it supports. Empty: it cannot be changed; missing: unknown (D-104). */
  efforts?: string[];
}

export interface AgentModels {
  /**
   * The full name of the model that would be used now, as far as it can be known without a request; undefined if none
   * is chosen.
   */
  current: string | undefined;
  list: AgentModel[];
}

export interface Asking extends Which {
  /** The directory it works in; settings there can name a model too. */
  dir?: string | undefined;
}

const LIMIT_MS = 30_000;

const claudeModels = (o: Asking): Promise<AgentModels> =>
  withClaude(o, async (session) => {
    const rows = await session.supportedModels();
    const { model: current } = await session.getContextUsage({ detail: 'summary' });
    // default means no choice, which the page has an entry for already. Names people wrote themselves are listed too,
    // but do not count as models it knows.
    const known = rows.filter((r) => r.value !== 'default' && r.description !== 'Custom model');
    return {
      current: current || undefined,
      list: known.map((r) => ({
        id: r.value,
        name: `${r.displayName}${r.resolvedModel ? tr` (${r.resolvedModel})` : ''}`,
        efforts: r.supportsEffort ? (r.supportedEffortLevels ?? []) : [],
      })),
    };
  });

interface PiModel {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
}
/**
 * It works this out the same way (models-configuration.md in the Pi docs): null means the level does not exist, and
 * xhigh and max only exist when written out.
 */
const piEfforts = ({ reasoning, thinkingLevelMap: map = {} }: PiModel) =>
  reasoning
    ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].filter(
        (l) => map[l] !== null && (!/^(xhigh|max)$/.test(l) || map[l] !== undefined),
      )
    : [];
const piId = (m: PiModel) => `${m.provider}/${m.id}`;

/**
 * Asks two questions in RPC mode and closes it (rpc-commands.md in the Pi docs). It only lists providers that are
 * signed in or have a key.
 */
function piModels({ proxy, model, dir }: Asking): Promise<AgentModels> {
  return new Promise((resolve, reject) => {
    const args = ['--mode', 'rpc', '--no-session'];
    const options = { env: machineEnv(proxy), cwd: dir ?? tmpdir(), timeout: LIMIT_MS, maxBuffer: 32 * 1024 * 1024 };
    const child = execFile(needProgram('pi'), args, options, (e, stdout, stderr) => {
      const said = stdout
        .split('\n')
        .filter((l) => l.includes('"response"'))
        .map((l) => JSON.parse(l) as { command: string; data?: { models?: PiModel[]; model?: PiModel } });
      const models = said.find((r) => r.command === 'get_available_models')?.data?.models;
      const state = said.find((r) => r.command === 'get_state')?.data;
      if (!models)
        return reject(new Error((stderr.trim() || e?.message || tr`Pi did not return a list of models`).slice(0, 300)));
      resolve({
        current: model ?? (state?.model && piId(state.model)),
        list: models.map((m) => ({
          id: piId(m),
          name: m.name && m.name !== m.id ? tr`${m.name} (${piId(m)})` : piId(m),
          efforts: piEfforts(m),
        })),
      });
    });
    // It only exits by itself if its stdin is closed after both answers.
    let answered = '';
    child.stdout?.on('data', (d) => {
      answered = `${answered.slice(-40)}${d}`;
      if (answered.includes('"command":"get_state"')) child.stdin?.end();
    });
    child.stdin?.on('error', () => {});
    child.stdin?.write('{"type":"get_available_models"}\n{"type":"get_state"}\n');
  });
}

const ASK: Record<AgentName, (o: Asking) => Promise<AgentModels>> = {
  'claude-code': claudeModels,
  pi: piModels,
  antigravity: antigravityModels,
};
export const agentModels = (name: AgentName, o: Asking): Promise<AgentModels> => ASK[name](o);
