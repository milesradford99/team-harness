// Choosing the model, shared by both modes (D-80): which one is really in use and which ones it can be changed to.
// Really asks once before changing and only saves if that passes; otherwise the old one stays.
import { type AgentKind, EFFORT_NAMES, type Effort, firstBot, type Settings } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { chosenEffort, chosenModel, chosenWindow, type Models, modelsOf, withModel } from '../models.ts';
import { runOf, tryRun } from './bot-edit.ts';
import { type Act, type Part, settingsOf } from './context.ts';
import { effortIn, effortSelect } from './effort.ts';
import { type Html, html, trHtml } from './html.ts';
import { alert, button, field, form, later, more, row, rows, select, sheet } from './ui.ts';
import { windowIn, windowName, windowSelect } from './window.ts';

const STEP = 'guide/model';
export const modelSheet = () => sheet(html`<h2>${tr`Model`}</h2>${later('models', tr`Reading the models`)}`);

/** One that is not on the list is entered separately. */
export const OTHER = 'other';
const EXAMPLE = {
  'claude-code': 'claude-sonnet-5-5',
  pi: 'anthropic/claude-sonnet-5-5',
  antigravity: 'gemini-4-neon-high',
};

interface ModelAsk {
  agent: AgentKind | undefined;
  direct: boolean;
  list: Models['list'];
  chosen: string;
  effort: string | undefined;
  /** What it says when none is chosen; if missing, one has to be chosen. */
  auto?: string | undefined;
  /** Why there is no list. */
  empty: string | undefined;
}

/** The fields for choosing the model and thinking effort. Without a list it can only be typed in. */
export function modelFields({ agent = 'claude-code', direct, list, chosen, effort, auto, empty }: ModelAsk): Html {
  const options: [string, string][] = [
    ...(auto === undefined ? [] : [['', auto] satisfies [string, string]]),
    ...(!chosen || list.some((m) => m.id === chosen) ? [] : [[chosen, chosen] satisfies [string, string]]),
    ...list.map((m): [string, string] => [m.id, m.name]),
  ];
  // If a choice is optional, empty means none, so the one in use has to be filled in, or saving again would quietly
  // remove it.
  const own = field(OTHER, tr`Model name`, {
    placeholder: direct ? EXAMPLE[agent] : '',
    ...(list.length
      ? { hint: tr`If filled in, this one is used.` }
      : { hint: empty, required: auto === undefined, value: auto === undefined ? '' : chosen }),
  });
  return html`${list.length ? html`${select('model', tr`Change the model`, options, chosen)}${more(tr`Use a model that is not on the list`, own)}` : own}${effortSelect({ agents: [agent], now: effort, list })}`;
}

function chooser(s: Settings, { current, list }: Models, empty?: string): Html {
  const chosen = chosenModel(s) ?? '';
  const now = current
    ? {
        lamp: 'ok' as const,
        title: trHtml`Current model: <b>${current}</b>`,
        note: chosen ? '' : tr`No model chosen; the agent uses its own settings`,
      }
    : { lamp: 'wait' as const, title: tr`No model chosen yet` };
  const auto = s.direct ? tr`Default, the agent's own settings` : undefined;
  return html`${rows([row(now)])}${form(
    'model-change',
    tr`Verifying, up to 3 minutes`,
    modelFields({ agent: s.agent, direct: !!s.direct, list, chosen, effort: chosenEffort(s), auto, empty }),
    windowSelect(chosenWindow(s)),
    html`<div class="end">${button(tr`Verify and change`, 'quiet')}</div>`,
  )}`;
}

export const modelPart: Part = async (w) => {
  const s = settingsOf(w);
  if (!s) return html``;
  try {
    const found = await modelsOf(w.state, firstBot(s));
    const why = found.refused
      ? tr`The provider refused to list its models (${found.refused}). You can ignore this if tasks work; otherwise check the API key`
      : tr`The provider offers no list of models`;
    return chooser(s, found, tr`${why}. To change the model, copy its name from the provider's documentation.`);
  } catch (e) {
    const known = { current: chosenModel(s), list: [] };
    return html`${alert('bad', tr`Cannot read the list of models: ${(e as Error).message}`)}${chooser(s, known)}`;
  }
};

/**
 * The setup wizard changes the model of the first bot; after the installation this is on the page of the bot
 * (console/bot-menu.ts).
 */
export const changeModel: Act = async (w, f) => {
  const go = STEP;
  const s = settingsOf(w);
  const name = f.get(OTHER) || f.get('model');
  if (!s || (!name && !s.direct)) return { go, bad: tr`Choose or enter a model.` };
  const how = { ...effortIn(f), ...windowIn(f) };
  const r = await tryRun(w, undefined, withModel(runOf(w, undefined), name, how));
  return 'bad' in r
    ? { go, bad: tr`The model was not changed. ${r.bad}` }
    : { go, good: tr`${changedTo(name, how)}; it was verified.` };
};

/** What it was changed to, in one sentence. */
export function changedTo(name: string, { effort, context }: { effort?: Effort; context?: number }): string {
  const level = effort ? tr`, with thinking effort ${EFFORT_NAMES[effort]}` : '';
  const size = context ? tr`, with a context window of ${windowName(context)} tokens` : '';
  return `${name ? tr`Changed to ${name}` : tr`Changed to the agent's own settings`}${level}${size}`;
}
