// Which model to use, the same for both modes (D-80): which one is used now, what it can be switched to, and really
// asking once before switching.
// The sandbox asks the provider, direct mode asks the agent itself. With a network line enabled everything goes through
// the line; if the line is down it reports an error instead of using this machine's own network (D-77).
import { type Check, EFFORT_NAMES, type Effort, type Settings } from '../config/index.ts';
import { type AgentModel, agentModels } from '../executor/index.ts';
import { listModels, RefusedError, seesImages } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import { type DirectSettings, directRun, isDirect } from './direct.ts';
import { openSplit } from './direct-line.ts';
import { withLine } from './line.ts';
import { type Asked, checkMode } from './model-check.ts';
import { settled } from './repairs.ts';
import type { State } from './state.ts';

export interface Models {
  /** The full name of the one that will really be used; undefined if the agent has not chosen one yet. */
  current: string | undefined;
  /** What it can be switched to; empty for providers without a list. id is what goes into the configuration. */
  list: AgentModel[];
  /**
   * The provider does not show its list. It may just not offer this, or the key may be wrong: opening a page does not
   * ask the model to find out.
   */
  refused?: string;
}

/** The model given in the configuration; direct mode can leave it out and use the agent's own settings. */
type Chosen = Pick<Settings, 'direct' | 'model'>;
export const chosenModel = (s: Chosen): string | undefined => (s.direct ? s.direct.model : s.model?.name);

export const chosenEffort = (s: Chosen): Effort | undefined => (s.direct ?? s.model)?.effort;

export const chosenWindow = (s: Chosen): number | undefined => (s.direct ?? s.model)?.context;

/**
 * The configuration after switching to this model, thinking effort and context window; what is not given is the
 * default. An empty model means none is specified, only possible in direct mode.
 */
export function withModel<T extends Chosen>(s: T, name: string, how: { effort?: Effort; context?: number } = {}): T {
  if (s.direct) {
    const { model: _, effort: _old, context: _size, ...direct } = s.direct;
    return { ...s, direct: { ...direct, ...(name ? { model: name } : {}), ...how } };
  }
  if (!s.model) return s;
  // Whether it can see images depends on the model, so it is tested again after a switch.
  const { images: _, effort: _old, context: _size, ...model } = s.model;
  return { ...s, model: { ...model, name, ...how } };
}

export async function modelsOf(state: State, { settings: s }: Asked): Promise<Models> {
  if (isDirect(s)) return askAgent(state, s);
  const { model } = s;
  if (!model) return { current: undefined, list: [] };
  const current = model.name;
  return withLine(state, s, async (send) => {
    const service = { ...model, key: state.secrets.get(model.account), send };
    try {
      return { current, list: await listModels(service) };
    } catch (e) {
      if (!(e instanceof RefusedError)) throw e;
      return { current, list: [], refused: e.message };
    }
  });
}

/**
 * Asks the agent itself a few things, not a task: with a line enabled, all of it goes through the line. proxy is the
 * address of the splitter.
 */
export async function throughLine<T>(
  state: State,
  settings: DirectSettings,
  use: (proxy: string | undefined) => Promise<T>,
): Promise<T> {
  const { line } = settings;
  const split = line && (await openSplit(state, settings, line, { everything: true }));
  try {
    // Checks the exit first. If the agent itself cannot connect it falls back to its built-in list without an error, so
    // waiting for it to say so does not work.
    await split?.guard.ready();
    return await use(split?.splitter.url('models'));
  } catch (e) {
    throw split?.problem() ?? e;
  } finally {
    split?.close();
  }
}

function askAgent(state: State, settings: DirectSettings): Promise<Models> {
  const { home, dir, model } = directRun(state.dataDir, settings.direct);
  return throughLine(state, settings, (proxy) =>
    agentModels(settings.agent ?? 'claude-code', { home, dir, model, proxy }),
  );
}

/**
 * An agent quietly switches to another level if the model does not support the chosen one; say so before saving
 * (D-104). If the model is not in the list it cannot be told, so it is not stopped.
 */
async function effortProblem(state: State, s: DirectSettings): Promise<string | undefined> {
  const { effort, model } = s.direct;
  if (!effort || !model) return undefined;
  const list = await askAgent(state, s).then(
    (m) => m.list,
    () => [],
  );
  const can = list.find((m) => m.id === model)?.efforts;
  if (!can || can.includes(effort)) return undefined;
  const names = Object.entries(EFFORT_NAMES)
    .filter(([e]) => can.includes(e))
    .map(([, name]) => name)
    .join(tr`, `);
  const why = names
    ? tr`Available: ${names}`
    : tr`The thinking effort of this model cannot be changed; choose "Default"`;
  return tr`The model ${model} does not support the thinking effort "${EFFORT_NAMES[effort]}". ${why}`;
}

/** It was really asked: why it failed, or whether it can see images (D-74, only tested in the sandbox). */
export type Tried = { bad: Check } | { images: boolean | undefined };

/** Really asks the model once with this bot's configuration. key: an API key not saved yet. */
export async function tryModel(state: State, bot: Asked, key?: string): Promise<Tried> {
  const s = bot.settings;
  const text = isDirect(s) ? await effortProblem(state, s) : undefined;
  if (text) return { bad: { level: 'fail', text } };
  const bad = (await settled(() => checkMode(state, bot, key))).find((c) => c.level === 'fail');
  if (bad) return { bad };
  const { model } = s;
  if (isDirect(s) || !model) return { images: undefined };
  const images = await withLine(state, s, (send) =>
    seesImages({ ...model, key: key ?? state.secrets.get(model.account), send }),
  ).catch(() => undefined);
  return { images };
}
