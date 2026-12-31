// Which model and thinking effort Antigravity uses (D-80, D-104), and the real question asked in checks. It merges
// models that only differ in level, such as `gemini-4-neon-low` and `gemini-4-neon-high`, into one with a separate
// level (seen in 1.6.4); both ways of writing them are accepted.

import { tr } from '../lang/index.ts';
import type { Acp } from './acp.ts';
import type { AgentModel, AgentModels } from './agent-models.ts';
import {
  type AntigravitySession,
  type AskOptions,
  needModels,
  openSession,
  troubleIn,
  withAntigravity,
} from './antigravity-cli.ts';
import { isExhausted, spentIn, UsageAsker } from './antigravity-plan.ts';
import { PlanSpent } from './plan.ts';

const MODEL = 'model';
const LEVEL = 'thought_level';

export interface Choice {
  model?: string | undefined;
  effort?: string | undefined;
}

const optionsOf = (s: AntigravitySession, id: string) => s.configOptions?.find((o) => o.id === id)?.options ?? [];
const allOf = (s: AntigravitySession) => s.models?.availableModels ?? [];

/** The merged models and the levels each has. Models that were not merged stay as they are, without levels. */
function modelsIn(s: AntigravitySession): AgentModel[] {
  const all = allOf(s);
  const merged = optionsOf(s, MODEL).filter((o) => !all.some((m) => m.modelId === o.value));
  const levels = (base: string) =>
    all.flatMap(({ modelId: id }) => (id.startsWith(`${base}-`) ? [id.slice(base.length + 1)] : []));
  const parts = new Set(merged.flatMap((o) => levels(o.value).map((l) => `${o.value}-${l}`)));
  return [
    ...merged.map((o) => ({ id: o.value, name: o.name, efforts: levels(o.value) })),
    ...all.filter((m) => !parts.has(m.modelId)).map((m) => ({ id: m.modelId, name: m.name, efforts: [] })),
  ];
}

export const antigravityModels = ({ model, ...o }: AskOptions & Choice): Promise<AgentModels> =>
  withAntigravity(o, async (acp, cwd) => {
    const s = await openSession(acp, { cwd, mcpServers: [] });
    needModels(s);
    return { current: model ?? s.models?.currentModelId, list: modelsIn(s) };
  });

/**
 * Switches to the given model and thinking effort and leaves alone what was not given. Returns the model really used,
 * written as in the usage data.
 */
export async function useModel(acp: Acp, s: AntigravitySession, { model, effort }: Choice): Promise<string> {
  const set = async (configId: string, value: string) => {
    const { configOptions } = await acp
      .call<Partial<AntigravitySession> | null>('session/set_config_option', {
        ...{ sessionId: s.sessionId, configId, value },
      })
      .then((r) => r ?? {});
    if (configOptions) s = { ...s, configOptions };
  };
  const current = s.models?.currentModelId ?? '';
  if (model && model !== current) {
    const known = allOf(s).some((m) => m.modelId === model) || optionsOf(s, MODEL).some((o) => o.value === model);
    if (!known) throw new Error(tr`Antigravity has no model ${model}`);
    await set(MODEL, model);
  }
  if (effort) {
    const levels = optionsOf(s, LEVEL).map((o) => o.value);
    if (!levels.includes(effort)) {
      const can = levels.length ? tr`. Available: ${levels.join(tr`, `)}` : '';
      throw new Error(tr`The current model does not support thinking effort ${effort}${can}`);
    }
    await set(LEVEL, effort);
  }
  const now = (id: string) => s.configOptions?.find((o) => o.id === id)?.currentValue;
  const full = `${now(MODEL)}-${now(LEVEL)}`;
  return allOf(s).some((m) => m.modelId === full) ? full : (model ?? current);
}

/** Really asks the model one question. */
export async function askAntigravity({ model, effort, ...o }: AskOptions & Choice): Promise<void> {
  let trouble: string | undefined;
  const asker = new UsageAsker();
  const update = (u: Record<string, unknown>) => {
    if (asker.take(u)) return;
    if (u.sessionUpdate === 'agent_message_chunk') trouble = troubleIn(String((u.content as { text?: string })?.text));
  };
  await withAntigravity(
    { ...o, limitMs: 120_000 },
    async (acp, cwd) => {
      const s = await openSession(acp, { cwd, mcpServers: [] });
      needModels(s);
      const used = await useModel(acp, s, { model, effort });
      await acp.call('session/prompt', {
        sessionId: s.sessionId,
        prompt: [{ type: 'text', text: 'Reply with only: ok' }],
      });
      if (trouble && isExhausted(trouble)) throw new PlanSpent(spentIn(await asker.ask(acp, s.sessionId), used));
    },
    { update },
  );
  if (trouble) throw new Error(trouble);
}
