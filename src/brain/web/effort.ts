// Choosing the thinking effort (D-104), next to choosing the model. The levels depend on the model, which is really
// asked once before saving; levels the agent does not know are not listed.
import { AGENT_EFFORTS, type AgentKind, EFFORT_NAMES, type Effort } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import type { Models } from '../models.ts';
import type { Form } from './context.ts';
import { type Html, html } from './html.ts';
import { select } from './ui.ts';

interface EffortAsk {
  /** Which agents can be chosen; several if the agent is chosen in the same form. */
  agents: AgentKind[];
  now: string | undefined;
  /** The list of models if known; then only levels one of them supports are listed. */
  list?: Models['list'];
}

export function effortSelect({ agents, now = '', list = [] }: EffortAsk): Html {
  const known = list.some((m) => m.efforts) ? new Set(list.flatMap((m) => m.efforts ?? [])) : undefined;
  const all = (Object.keys(EFFORT_NAMES) as Effort[]).filter((e) => agents.some((a) => AGENT_EFFORTS[a].includes(e)));
  // The one in use always stays, or saving again would quietly change it.
  const can = all.filter((e) => !known || known.has(e) || e === now);
  const only = (e: Effort) => (agents.every((a) => AGENT_EFFORTS[a].includes(e)) ? '' : tr` (Pi only)`);
  const options = can.map((e): [string, string] => [e, `${EFFORT_NAMES[e]}${only(e)}`]);
  return html`${select('effort', tr`Thinking effort`, [['', tr`Default, decided by the agent and model`], ...options], now)}<p class="soft small">${tr`A higher effort answers more slowly and uses more quota. The levels depend on the model and are verified before saving.`}</p>`;
}

/** The one chosen in the form; empty is the default. */
export function effortIn(f: Form): { effort?: Effort } {
  const asked = f.get('effort');
  return Object.hasOwn(EFFORT_NAMES, asked) ? { effort: asked as Effort } : {};
}
