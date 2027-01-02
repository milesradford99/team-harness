// Which bot runs a scheduled task and with which model (D-107). A model only counts once it was really asked; changing
// the bot means checking groups and adding it there, which the service does.
import { type Bot, EFFORT_NAMES } from '../../../config/index.ts';
import type { TurnModel } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import { isPrivateDest, onlyOwner, type Schedule, scheduleBot, scheduleTitle } from '../../../session/index.ts';
import { chosenModel, modelsOf, tryModel, withModel } from '../../models.ts';
import { botsOf, botTitle } from '../bots.ts';
import type { Act, Part, Web } from '../context.ts';
import { FIRST, keyOf, schedulesOf } from '../data.ts';
import { effortIn } from '../effort.ts';
import { type Html, html, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { modelFields, OTHER } from '../model-choice.ts';
import { alert, button, confirm, form, later, menu, more, press, select } from '../ui.ts';
import { explain } from '../vendors.ts';
import { card, facts, type Names, pad } from './parts.ts';
import { needsBotEnable } from './schedule-menu.ts';
import { placeOf } from './schedules.ts';

export const explainModelBad = (b: Bot, text: string) => (b.settings.direct ? text : explain(text));

const botOf = (w: Web, s: Schedule) => botsOf(w).find((b) => b.id === scheduleBot(s));
/**
 * Only matches a change of the bot that is really in progress or waiting, not one taken back (cancelling) or failed.
 */
const activeBotWish = (w: Web, id: number) =>
  schedulesOf(w)
    .wishes()
    .find((x) => x.scheduleId === id && x.what === 'bot' && (x.state === 'pending' || x.state === 'waiting'));

const modelText = (b: Bot | undefined, own: TurnModel | undefined) => {
  if (own) return `${own.name}${own.effort ? tr`, thinking effort ${effortName(own.effort)}` : ''}`;
  const its = b && chosenModel(b.settings);
  return tr`same as the bot${its ? tr` (${its})` : ''}`;
};
const effortName = (e: string) => (Object.hasOwn(EFFORT_NAMES, e) ? EFFORT_NAMES[e as keyof typeof EFFORT_NAMES] : e);
const which = (s: Schedule) => html`<input type="hidden" name="id" value="${s.id}">`;

/** What happens when the bot changes. */
const botNote = (s: Schedule, names: Names): string =>
  tr`${
    isPrivateDest(s)
      ? tr`This is a scheduled task in a private chat. If ${names.of(keyOf(s.owner))} has not sent the new bot a message yet, they are asked to, and the change completes automatically once they have.`
      : tr`The new bot joins the group it runs in if it is not there, and is enabled there if it is not enabled yet (this applies to the whole group).`
  } What it does and its granted access stay the same; unless you choose a new model, a model set separately changes to that of the new bot. The person who arranged it is told.`;

const botChoice = (w: Web, b: Bot): string =>
  `${botTitle(w, b.id)}${b.settings.direct ? tr` (direct mode, no sandbox)` : ''}`;

/**
 * The cell for the bot and model: clicking a bot changes to it; if a whole group has to be enabled, asks to confirm
 * first; which models can be chosen has to be asked, so only when opened.
 */
export function botMenu(w: Web, s: Schedule, names: Names): Html {
  const curBot = scheduleBot(s);
  const now = html`${botTitle(w, curBot)}${s.model && html`<small class="soft"> ${s.model.name}</small>`}`;
  if (!s.spec) return now;
  const bots = botsOf(w);
  const mine = bots.some((b) => b.id === curBot);
  const destKey = placeOf(s);
  const directList = bots.filter((b) => isPrivateDest(s) || !needsBotEnable(w, destKey, b.id));
  const needHostList = bots.filter((b) => !isPrivateDest(s) && needsBotEnable(w, destKey, b.id));
  const pick = form(
    'schedule-bot',
    tr`Submitting`,
    html`${which(s)}<ul>${directList.map((b) => {
      const on = b.id === curBot;
      return html`<li><button class="it" name="bot" value="${b.id ?? FIRST}"${on && html` disabled aria-current="true"`}><span>${botChoice(w, b)}</span>${on && icon('check')}</button></li>`;
    })}</ul>`,
  );
  const hostPicks = needHostList.map((b) => {
    const note = tr`The bot "${botTitle(w, b.id)}" will be enabled in "${names.of(destKey)}" (this applies to the whole group: all its members can use it).`;
    const go = press('schedule-bot', tr`Confirm the change and enable it`, {
      kind: 'mini',
      with: { id: String(s.id), bot: b.id ?? FIRST, allowEnable: '1' },
    });
    return html`<details class="careful"><summary>${trHtml`${botChoice(w, b)} (has to be enabled in the group)`}</summary>${confirm(note, go)}</details>`;
  });
  const others = bots.some((b) => b.id !== curBot);
  const tip = others ? botNote(s, names) : trHtml`There is only one bot. <a href="bots">Add a bot</a> to change it.`;
  const model = html`<hr><div class="fill" data-open="part/schedule-models?id=${s.id}"><p class="wait busy">${tr`Reading the models`}</p></div>`;
  const body = html`<p class="tt">${tr`Bot`}</p>${pick}${hostPicks}<p class="tip">${tip}</p>${mine && model}`;
  return menu(`bot-${s.id}`, tr`Bot and model of ${scheduleTitle(s)}`, now, body);
}

function botForm(w: Web, s: Schedule, names: Names): Html {
  const curBot = scheduleBot(s);
  const bots = botsOf(w);
  if (bots.length < 2 && curBot === bots[0]?.id)
    return html`<p class="soft small">${trHtml`There is only one bot. <a href="bots">Add a bot</a> to change it.`}</p>`;
  const destKey = placeOf(s);
  const options = bots.map((b): [string, string] => {
    const need = !isPrivateDest(s) && needsBotEnable(w, destKey, b.id);
    return [b.id ?? FIRST, `${botChoice(w, b)}${need ? tr` (has to be enabled in the group)` : ''}`];
  });
  const anyNeed = !isPrivateDest(s) && bots.some((b) => b.id !== curBot && needsBotEnable(w, destKey, b.id));
  return more(
    tr`Change the bot`,
    form(
      'schedule-bot',
      tr`Submitting`,
      which(s),
      select('bot', tr`Bot`, options, curBot ?? FIRST),
      anyNeed &&
        html`<label class="f"><input type="checkbox" name="allowEnable" value="1"> ${trHtml`Also enable the chosen bot in "${names.of(destKey)}" (this applies to the whole group: all its members can use it)`}</label>`,
      html`<p class="soft small">${botNote(s, names)}</p>`,
      html`<div class="end">${button(tr`Change`, 'quiet')}</div>`,
    ),
  );
}

export function setupCard(w: Web, s: Schedule, names: Names): Html {
  const curBot = scheduleBot(s);
  const b = botOf(w, s);
  const about = facts([
    [tr`Bot`, html`<a href="bots/${b?.id ?? FIRST}">${botTitle(w, curBot)}</a>${!b && tr` (deleted)`}`],
    [tr`Model`, modelText(b, s.model)],
  ]);
  const why = onlyOwner(s);
  if (why) return card(tr`Bot and model`, pad(about, html`<p class="soft small">${why}</p>`));
  if (!s.spec || s.state === 'deleted') return card(tr`Bot and model`, pad(about));
  const [last] = schedulesOf(w).runs(s.id, 1);
  const suspect =
    s.model &&
    (!b || (last?.state === 'failed' && /model|模型|not found|不支持|不可用/i.test(last.note))) &&
    alert(
      'warn',
      trHtml`The model set for this task (${s.model.name}) may no longer work. ${press('schedule-model', tr`Use the bot's model again`, { kind: 'quiet mini', with: { id: String(s.id), model: '' } })}`,
    );
  const model = b && more(tr`Change the model`, later(`schedule-models?id=${s.id}`, tr`Reading the models`));
  return card(tr`Bot and model`, pad(suspect, about, botForm(w, s, names), model));
}

export const scheduleModels: Part = async (w, { q }) => {
  const s = schedulesOf(w).get(Number(q.get('id')));
  const botWish = s && activeBotWish(w, s.id);
  const b = s && botsOf(w).find((x) => x.id === (botWish ? botWish.bot : scheduleBot(s)));
  if (!s || !b) return html``;
  const found = await modelsOf(w.state, b).catch((e: Error) => e);
  const list = found instanceof Error ? [] : found.list;
  const missing =
    s.model &&
    list.length > 0 &&
    !list.some((m) => m.id === s.model?.name) &&
    alert(
      'warn',
      trHtml`The model set for this task, ${s.model.name}, is not among those this bot can use and may no longer work. ${press('schedule-model', tr`Use the bot's model again`, { kind: 'quiet mini', with: { id: String(s.id), model: '' } })}`,
    );
  const its = chosenModel(b.settings);
  const fields = modelFields({
    ...{ agent: b.settings.agent, direct: !!b.settings.direct, list },
    ...{ chosen: s.model?.name ?? '', effort: s.model?.effort },
    auto: tr`same as the bot${its ? tr` (${its})` : ''}`,
    empty: tr`There is no list of models to choose from; copy the name of the model from the provider's documentation. Leave it empty to use the bot's.`,
  });
  return html`${found instanceof Error && alert('bad', tr`Cannot read the list of models: ${found.message}`)}${missing}${form(
    'schedule-model',
    tr`Verifying, up to 3 minutes`,
    which(s),
    fields,
    html`<p class="soft small">${tr`It uses the bot's model account and only affects the automatic runs of this task. One request is sent to the model before saving.`}</p>`,
    html`<div class="end">${button(tr`Verify and change`, 'quiet')}</div>`,
  )}`;
};

const GONE = { go: 'schedules', bad: tr`This scheduled task does not exist or was deleted.` };
/** Without a confirmed content there is nothing to run and nothing to set. */
function editable(w: Web, id: string): Schedule | undefined {
  const s = schedulesOf(w).get(Number(id));
  return s?.spec && s.state !== 'deleted' ? s : undefined;
}

async function applyModel(w: Web, s: Schedule, b: Bot, name: string, eff: ReturnType<typeof effortIn>) {
  const store = schedulesOf(w);
  const botWish = activeBotWish(w, s.id);
  if (!name) {
    if (botWish) store.updateFor(s.id, 'bot', { model: undefined });
    else store.wish(s.id, 'model', tr`Admin`);
    return { good: tr`It will use the bot's model shortly, and the person who arranged it is told.` };
  }
  const r = await tryModel(w.state, { settings: withModel(b.settings, name, eff) });
  if ('bad' in r) return { bad: tr`The model was not changed. ${explainModelBad(b, r.bad.text)}` };
  const { effort } = eff;
  const model = { name, ...(effort ? { effort } : {}), ...(r.images === undefined ? {} : { images: r.images }) };
  if (botWish) {
    // Updates the model in the change of the bot that is in progress or waiting, without resetting its state or sending
    // the private reminder again.
    if (store.updateFor(s.id, 'bot', { model }))
      return { good: tr`The model ${name} is verified and will be used once the bot has changed.` };
  }
  if (scheduleBot(store.get(s.id) ?? s) !== b.id) return { bad: tr`The bot has changed. Choose the model again.` };
  store.wish(s.id, 'model', tr`Admin`, { model });
  return { good: tr`The model ${name} is verified and will be changed shortly; the person who arranged it is told.` };
}

export const setupActs: Record<string, Act> = {
  'schedule-bot': (w, f) => {
    const s = editable(w, f.get('id'));
    if (!s) return GONE;
    const b = botsOf(w).find((x) => (x.id ?? FIRST) === f.get('bot'));
    if (!b) return { bad: tr`This bot does not exist.` };
    if (b.id === scheduleBot(s)) return { bad: tr`It already runs with this bot, so nothing was changed.` };
    const needHost = !isPrivateDest(s) && needsBotEnable(w, placeOf(s), b.id);
    if (needHost && f.get('allowEnable') !== '1')
      return {
        bad: tr`The bot "${botTitle(w, b.id)}" is not enabled in the group it runs in. Check the box to enable it, then change.`,
      };
    schedulesOf(w).wish(s.id, 'bot', tr`Admin`, { bot: b.id, ...(needHost ? { allowEnable: true } : {}) });
    return { good: tr`It will change to "${botTitle(w, b.id)}" shortly, and the person who arranged it is told.` };
  },
  'schedule-model': async (w, f) => {
    const s = editable(w, f.get('id'));
    const botWish = s && activeBotWish(w, s.id);
    const b = s && botsOf(w).find((x) => x.id === (botWish ? botWish.bot : scheduleBot(s)));
    if (!s || !b) return GONE;
    const name = f.get(OTHER) || f.get('model');
    const eff = effortIn(f);
    if (!name && eff.effort) return { bad: tr`To set the thinking effort separately, choose a model as well.` };
    return applyModel(w, s, b, name, eff);
  },
};
