// Bots: which ones there are, the agent, account and model of each, and whether they are connected (D-88); click on
// something to change it (D-116, bot-menu.ts). The shared network line is on this page too.
// They are added in bot-add.ts, and the settings of one bot are in bot-page.ts.
import { AGENT_NAMES, type Bot, EFFORT_NAMES } from '../../../config/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { readLineNow } from '../../line.ts';
import { readPulse } from '../../pulse.ts';
import { anyOf, hrefOf } from '../bot-edit.ts';
import { type BotState, botsOf, botTitle, stateOf } from '../bots.ts';
import { type Part, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { activity, turnsOf } from '../data.ts';
import { officeOf, reportOf } from '../feishu-link.ts';
import { type Html, html, table, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { MODES } from '../mode-step.ts';
import { planMeter } from '../plan-view.ts';
import { press, row, rows } from '../ui.ts';
import { windowName } from '../window.ts';
import { accountMenu, accountNow, agentMenu, modelMenu, modelNote, nameMenu, planKey } from './bot-menu.ts';
import { manyCard, manyResult } from './bots-many.ts';
import { nowOf, pickAll, pickBar, pickBox, pickOf } from './bots-pick.ts';
import { block, card, chip, empty } from './parts.ts';

const STATE: Record<BotState, Html> = {
  on: chip('ok', tr`Connected`),
  lost: chip('bad', tr`Not connected`),
  stopped: chip('bad', tr`Line problem, requests disabled`),
  pending: chip('warn', tr`Not in use yet`),
  off: chip('off', tr`Service not running`),
};
export const signOf = (w: Web, id: string | undefined) => STATE[stateOf(w, id)];

/** The agent and model in one sentence. */
export function runs({ settings: s }: Bot): string {
  const agent = AGENT_NAMES[s.agent ?? 'claude-code'];
  const id = s.model?.account ?? s.direct?.account;
  const account = id && s.accounts?.[id]?.name;
  const { effort, context } = s.model ?? s.direct ?? {};
  const level = `${effort ? tr`, thinking effort ${EFFORT_NAMES[effort]}` : ''}${context ? tr`, context window ${windowName(context)} tokens` : ''}`;
  if (s.model) return tr`${agent}, ${s.model.name}${level}, ${account}`;
  const login = account ?? tr`this machine's login`;
  return tr`${agent}, ${login}${s.direct?.model ? tr`, ${s.direct.model}` : ''}${level}`;
}
export const modeName = ({ settings: s }: Bot) => MODES[s.direct ? 'direct' : 'sandbox'];

/** There is only one network line, shared by the bots (D-77); whether a bot uses it is switched in its settings. */
function lineCard(w: Web): Html {
  const exit = settingsOf(w)?.line?.exit;
  const bots = botsOf(w);
  const go = (href: string, text: string) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;
  const show = (o: Parameters<typeof row>[0]) => card(tr`Network line`, rows([row(o)]));
  if (!exit) {
    const note = tr`Once set up, model requests leave through the VPN and ISP you choose instead of this machine's network`;
    return show({ lamp: 'wait', title: tr`Not enabled`, note, action: go('guide/line', tr`Set up`) });
  }
  const used = bots.filter((b) => b.settings.line).length;
  const now = readPulse(w.state.db) ? readLineNow(w.state.db) : undefined;
  const title = now?.stopped ? tr`Model requests are disabled` : now?.problem ? tr`Connection problem` : tr`Enabled`;
  return show({
    lamp: now?.stopped ? 'bad' : now?.problem ? 'warn' : 'ok',
    title: trHtml`${title}, exit <code>${exit.ip}</code> (${exit.region})`,
    note: tr`Model requests of ${used} of ${bots.length} bots go through the line`,
    action: go('guide/line', tr`Edit`),
  });
}

/** Whether it is connected, and once more whether permissions are missing in Feishu: they can be added right there. */
export const botState: Part = async (w, { q }) => {
  const b = anyOf(w, q.get('bot') || undefined);
  if (!b) return { go: 'bots' };
  const sign = signOf(w, b.id);
  const r = await (b.id ? officeOf(w, b.id)?.report() : reportOf(w))?.catch(() => undefined);
  const lost = r && !r.problem ? r.needs.filter((n) => !n.granted).length : 0;
  if (!lost) return sign;
  const fix = press('bot-ask', tr`Add with one click`, {
    kind: 'text mini',
    busy: tr`Getting it`,
    with: { bot: b.id ?? '' },
  });
  return html`${sign}<div class="soft small">${trHtml`${lost} ${plural(lost, 'permission')} missing ${fix}`}</div>`;
};

export const botsPage: View = (w, v): Screen => {
  const ready = settingsOf(w)?.channel === 'feishu';
  const line = settingsOf(w)?.line !== undefined;
  const used = activity(turnsOf(w), (t) => t.bot ?? '');
  const bots = botsOf(w);
  // With only one there is nothing to change together.
  const many = bots.length > 1;
  const picked = v.q.getAll('pick');
  const doing = manyCard(w, v);
  const lines = bots.map((b) => {
    const plan = planKey(w, b);
    const sub = (text: string) => html`<div class="soft small">${text}</div>`;
    return [
      html`<div class="tick">${many && pickBox(w, b, picked.includes(pickOf(b)))}<div><a href="${hrefOf(b.id)}"><b>${botTitle(w, b.id)}</b></a> ${nameMenu(w, b, icon('pen'), 'pen')}${sub(tr`${modeName(b)}, ${used.get(b.id ?? '')?.count ?? 0} ${plural(used.get(b.id ?? '')?.count ?? 0, 'task')} in 30 days`)}</div></div>`,
      agentMenu(b),
      html`${accountMenu(w, b)}${sub(accountNow(w, b).note)}`,
      html`${modelMenu(b)}${sub(modelNote(b))}`,
      plan ? planMeter(w, plan) : html`<span class="soft">–</span>`,
      html`<div data-load="part/bot-state?bot=${b.id ?? ''}">${signOf(w, b.id)}</div>${line && sub(b.settings.line ? tr`through the network line` : tr`not through the network line`)}`,
      html`<a class="btn quiet mini" href="${hrefOf(b.id)}">${tr`Settings`}</a>`,
    ];
  });
  const name = many ? html`<div class="tick">${pickAll()}<span class="wider">${tr`Bot`}</span></div>` : tr`Bot`;
  return {
    title: tr`Bots`,
    lead: tr`Click an agent, account or model to change it; once verified it is used from the next task on. ${many ? tr`Select several to change them together.` : ''}`,
    at: 'bots',
    ...(ready ? { actions: html`<a class="btn" href="bots/add">${tr`Add a bot`}</a>` } : {}),
    body: html`${manyResult(w, v)}${
      ready
        ? block(
            many && pickBar(w, doing ? nowOf(v.q) : ''),
            table([name, tr`Agent`, tr`Account`, tr`Model`, tr`Plan usage`, tr`Status`, ''], lines, ''),
          )
        : block(
            empty(
              tr`Feishu is not connected yet`,
              '',
              html`<a class="btn" href="guide/feishu">${tr`Connect Feishu`}</a>`,
            ),
          )
    }
${doing}${lineCard(w)}`,
  };
};
