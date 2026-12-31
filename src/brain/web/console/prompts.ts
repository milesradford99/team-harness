// Prompts: everything a bot really receives when it starts working, and all text written by Team Harness (D-84).
// Captured on this machine when first opened and then kept in memory; captured again when the bot's settings change.
import { type Bot, everyBot } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { type Captured, rehearse, SCENES, type Scene } from '../../prompts/rehearse.ts';
import { botTitle } from '../bots.ts';
import { type Act, type Part, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { FIRST } from '../data.ts';
import { type Html, html, trHtml } from '../html.ts';
import { alert, poll, press, working } from '../ui.ts';
import { empty } from './parts.ts';
import { capturedView, catalogView } from './prompt-view.ts';

export interface PromptJob {
  /** The bot's settings at the time of the capture. */
  basis: string;
  got?: Captured;
  failed?: string;
  running: Promise<void>;
}

const isScene = (s: string | null): s is Scene => s !== null && Object.hasOwn(SCENES, s);

/** Which bot and scene to show; by default the first bot and the background task. */
function chosen(w: Web, q: URLSearchParams) {
  const settings = settingsOf(w);
  const bots = settings ? everyBot(settings) : [];
  const bot = bots.find((b) => (b.id ?? FIRST) === q.get('bot')) ?? bots[0];
  const asked = q.get('scene');
  const scene = isScene(asked) ? asked : 'task';
  const id = bot?.id ?? FIRST;
  return { bots, bot, id, scene, basis: JSON.stringify(bot?.settings) };
}

const at = (bot: string, scene: Scene) => `prompts?${new URLSearchParams({ bot, scene })}`;

/** Captured, and the settings have not changed since. */
const ready = (w: Web, id: string, basis: string) => {
  const job = w.prompts.get(id);
  return job?.basis === basis && (job.got || job.failed) ? job : undefined;
};

async function capture({ state }: Web, bot: Bot, job: PromptJob) {
  try {
    job.got = await rehearse(state, bot);
  } catch (e) {
    job.failed = (e as Error).message;
  }
}

/** Asked by the waiting notice on the page: starts the capture if it has not started. */
export const promptsPart: Part = (w, { q }) => {
  const { bot, id, scene, basis } = chosen(w, q);
  if (!bot || ready(w, id, basis)) return { go: at(id, scene) };
  const last = w.prompts.get(id);
  if (last?.basis !== basis) {
    // If the settings just changed, waits for the previous capture before starting again.
    const job: PromptJob = { basis, running: Promise.resolve(last?.running).then(() => capture(w, bot, job)) };
    w.prompts.set(id, job);
  }
  return waiting;
};

const waiting = working(
  tr`Starting the agent on this machine to capture the prompts, which usually takes a few seconds. The model is not called and no quota is used.`,
);

const picker = (name: string, label: string, choices: [string, string][], value: string) =>
  html`<select name="${name}" aria-label="${label}">${choices.map(([v, t]) => html`<option value="${v}"${v === value && html` selected`}>${t}</option>`)}</select>`;

const tabs = (all: boolean) =>
  html`<nav class="tabs" aria-label="${tr`Prompts`}">${[
    ['prompts', tr`What it really receives`, !all] as const,
    ['prompts?view=all', tr`All of our text`, all] as const,
  ].map(([href, name, now]) => html`<a href="${href}"${now && html` aria-current="page"`}>${name}</a>`)}</nav>`;

function received(w: Web, q: URLSearchParams): Html {
  const { bots, bot, id, scene, basis } = chosen(w, q);
  if (!bot) return empty(tr`No bot is configured`);
  const pickers = html`<form class="bar" action="prompts" data-auto>${
    bots.length > 1 &&
    picker(
      'bot',
      tr`Bot`,
      bots.map((b) => [b.id ?? FIRST, botTitle(w, b.id)]),
      id,
    )
  }${picker('scene', tr`Scene`, Object.entries(SCENES), scene)}<noscript><button class="btn quiet">${tr`Show`}</button></noscript></form>`;
  const job = ready(w, id, basis);
  if (!job) return html`${pickers}${poll(at(id, scene), waiting, 500)}`;
  if (!job.got) return html`${pickers}${alert('bad', tr`Could not capture the prompts: ${job.failed}`)}`;
  return html`${pickers}${capturedView(job.got, scene, (s) => at(id, s))}`;
}

const NO_CATALOG = trHtml`This list is not available when running directly from source. Run <code>npm run docs:prompts</code> in the repository to create and read it.`;

export const promptsPage: View = (w, { q }): Screen => {
  const all = q.get('view') === 'all';
  const { id, scene } = chosen(w, q);
  const list = w.catalog;
  const body = all
    ? list
      ? catalogView(list)
      : empty(tr`The list of texts is not available`, NO_CATALOG)
    : received(w, q);
  return {
    title: tr`Prompts`,
    lead: tr`Everything an agent receives when it starts working. Open any part to read the original text.`,
    at: 'prompts',
    ...(all ? {} : { actions: press('prompts-again', tr`Capture again`, { kind: 'quiet', with: { bot: id, scene } }) }),
    body: html`${tabs(all)}${body}`,
  };
};

export const promptActs: Record<string, Act> = {
  'prompts-again'(w, f) {
    const [bot, scene] = [f.get('bot'), f.get('scene')];
    const last = w.prompts.get(bot);
    // One that is still running need not start over.
    if (last?.got || last?.failed) w.prompts.delete(bot);
    return { go: at(bot, isScene(scene) ? scene : 'task') };
  },
};
