// Whether a bot's model works (D-80): really asks once, or only looks at the configuration. Really asking uses quota,
// so it only happens when someone clicks verify, runs the self-check or saves the configuration (D-104).
import { type AgentKind, type Bot, type Check, idleProxy, type ModelSettings } from '../config/index.ts';
import { checkAgent } from '../executor/index.ts';
import { pingModel, unreachable } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { checkDirect, isDirect } from './direct.ts';
import { withLine } from './line.ts';
import { agentCheck } from './repairs.ts';
import type { State } from './state.ts';

/** What to say if it works, and what to say and how to fix it if it does not. */
export const judge = (ok: string, bad: string, problem: string | undefined, fix: string, at: Check['at']): Check =>
  problem === undefined
    ? { level: 'ok', text: ok }
    : { level: 'fail', text: tr`${bad}: ${problem}`, fix, ...(at ? { at } : {}) };

/**
 * Whether it can see images was detected when the model was configured (D-74); this only reports it, without another
 * request.
 */
const sight = (images: boolean | undefined): Check =>
  images === undefined
    ? {
        level: 'warn',
        text: tr`It is not known whether the model supports images; treated as not supported for now`,
        fix: tr`Run team-harness and verify the model again under "Bots"`,
        at: 'bot',
      }
    : {
        level: 'ok',
        text: images
          ? tr`The model supports images`
          : tr`The model does not support images, so images are not sent to it`,
      };

/** Which bot to check: the configuration may not be saved yet, and only the key of its own account is used (INV-19). */
export type Asked = Pick<Bot, 'settings'>;

/**
 * How each agent writes the thinking effort in the sandbox; must match executor/pi.ts. For those that take a number of
 * tokens, the smallest level is enough to know whether it is supported.
 */
function thinkingOf(
  agent: AgentKind | undefined,
  { name, effort }: ModelSettings,
): Record<string, unknown> | undefined {
  if (!effort) return undefined;
  if (agent !== 'pi') return { output_config: { effort } };
  if (effort === 'off') return { thinking: { type: 'disabled' } };
  if (!name.startsWith('claude-')) return { thinking: { type: 'enabled', budget_tokens: 1024 }, max_tokens: 1025 };
  return { thinking: { type: 'adaptive' }, output_config: { effort: effort === 'minimal' ? 'low' : effort } };
}

/**
 * Whether the Pi used in the sandbox is installed; Claude Code is installed together with the brain and needs no check.
 */
async function checkPi(agent: AgentKind | undefined): Promise<Check[]> {
  if (agent !== 'pi') return [];
  const pi = await checkAgent('pi', false);
  return ['version' in pi ? { level: 'ok', text: tr`Pi ${pi.version} is installed` } : agentCheck(pi)];
}

/** Sandbox mode: really asks the model service used by the relay once. */
async function checkModel(state: State, { settings }: Asked, typed?: string): Promise<Check[]> {
  const { model, agent, line } = settings;
  if (!model) return [];
  const key = typed ?? state.secrets.get(model.account);
  const problem = await withLine(state, settings, (send) =>
    pingModel({ ...model, key, send, thinking: thinkingOf(agent, model) }),
  ).catch((e: Error) => e.message);
  const fix =
    (problem?.startsWith(unreachable(model.url)) && idleProxy()) ||
    tr`Run team-harness and change the model settings under "Bots"`;
  const answered = judge(tr`Connected to the model ${model.name}`, tr`The model cannot be used`, problem, fix, 'bot');
  const through: Check[] = line
    ? [
        {
          level: 'ok',
          text: tr`Model requests go through the network line, exit ${line.exit.ip} (${line.exit.region})`,
        },
      ]
    : [];
  const checks = problem === undefined ? [answered, ...through, sight(model.images)] : [answered];
  return [...checks, ...(await checkPi(agent))];
}

/**
 * Whether a bot really works: in the sandbox it asks the model service, in direct mode it has the agent answer
 * something. key: an API key not saved yet.
 */
export const checkMode = (state: State, bot: Asked, key?: string): Promise<Check[]> =>
  isDirect(bot.settings) ? checkDirect(state, bot.settings) : checkModel(state, bot, key);

/**
 * Only looks at whether the configuration is right, without asking the model or using quota: used when a page is opened
 * (D-104).
 */
export async function lookMode(state: State, { settings }: Asked): Promise<Check[]> {
  if (isDirect(settings)) return checkDirect(state, settings, { ask: false });
  const { model, agent } = settings;
  if (!model) return [];
  const fix = tr`Run team-harness and change the model settings under "Bots"`;
  const problem = state.secrets.get(model.account) === undefined ? tr`The API key is missing` : undefined;
  const set = {
    ...judge(tr`The model ${model.name} is configured`, tr`The model cannot be used`, problem, fix, 'account'),
    who: model.account,
  };
  return [set, ...(problem ? [] : [sight(model.images)]), ...(await checkPi(agent))];
}
