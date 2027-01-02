// Actions on several scheduled tasks at once: pause, move to the team group, change the bot or the model.
// The verification of the same bot with the same model is shared within one action, so the model is not asked once per
// task; each result is shown, and failed ones can be retried right away.
import type { TurnModel } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import {
  isPrivateDest,
  onlyOwner,
  type Schedule,
  scheduleBot,
  scheduleTitle,
  type WishFor,
} from '../../../session/index.ts';
import { tryModel, withModel } from '../../models.ts';
import { botsOf, botTitle } from '../bots.ts';
import type { Act, Visit, Web } from '../context.ts';
import { FIRST, schedulesOf } from '../data.ts';
import { type Html, html, trHtml } from '../html.ts';
import { button, form, press, row, rows } from '../ui.ts';
import { card, pad } from './parts.ts';
import { needsBotEnable } from './schedule-menu.ts';
import { explainModelBad } from './schedule-setup.ts';
import { hallOf, placeOf } from './schedules.ts';

type BatchWhat = 'pause' | 'move' | 'bot' | 'model';
interface BatchEntry {
  id: number;
  title: string;
  ok: boolean;
  note: string;
  retry?: Record<string, string>;
}
interface BatchReport {
  what: BatchWhat;
  entries: BatchEntry[];
}

const LABELS: Record<BatchWhat, string> = {
  pause: tr`Batch pause`,
  move: tr`Batch move to the team group`,
  bot: tr`Batch change of the bot`,
  model: tr`Batch change of the model`,
};

/** The bar for these actions: submitted after selecting tasks in the table above. */
export function batchBar(w: Web, all: Schedule[]): Html | false {
  if (!all.length) return false;
  const hall = schedulesOf(w).hall();
  const bots = botsOf(w);
  const botOpts = bots.map((b): [string, string] => [b.id ?? FIRST, botTitle(w, b.id)]);
  return card(
    tr`Batch actions`,
    pad(
      html`<p class="soft small">${tr`Select scheduled tasks in the list above and choose an action. The result of each is shown and refreshed automatically.`}</p>`,
      html`<div class="acts">
        <button class="btn quiet mini" name="what" value="pause" form="sched-batch">${tr`Pause the selected`}</button>
        ${hall && html`<button class="btn quiet mini" name="what" value="move" form="sched-batch">${tr`Move the selected to the team group`}</button>`}
      </div>`,
      bots.length > 1 &&
        html`<div class="line"><label class="f">${tr`Change to the bot`}<select name="bot" form="sched-batch">${botOpts.map(([v, text]) => html`<option value="${v}">${text}</option>`)}</select></label><button class="btn quiet mini" name="what" value="bot" form="sched-batch">${tr`Change the bot of the selected`}</button></div>`,
      (hall || bots.length > 1) &&
        html`<label class="f"><input type="checkbox" name="allowEnable" value="1" form="sched-batch"> ${tr`Allow enabling the bot in target groups where it is not enabled yet (this applies to the whole group: all its members can use it. Without this, tasks that need it are skipped with a note)`}</label>`,
      html`<div class="line"><label class="f">${tr`Set the model (leave empty to follow the bot)`}<input name="model" type="text" autocomplete="off" spellcheck="false" form="sched-batch"></label><button class="btn quiet mini" name="what" value="model" form="sched-batch">${tr`Change the model of the selected`}</button></div>`,
    ),
  );
}

/** The result of each task after such an action. */
export function batchResult(_w: Web, { keep }: Visit): Html | undefined {
  if (!keep.batchResult) return undefined;
  const report = JSON.parse(keep.batchResult) as BatchReport;
  const ok = report.entries.filter((e) => e.ok).length;
  const list = report.entries.map((e) => {
    const action = e.retry ? press('schedule-batch', tr`Retry`, { kind: 'quiet mini', with: e.retry }) : undefined;
    return row({
      lamp: e.ok ? 'ok' : 'bad',
      title: html`<a href="schedules/${e.id}">${e.title}</a>`,
      note: e.note,
      ...(action ? { action } : {}),
    });
  });
  return card(
    tr`${LABELS[report.what]}: ${ok} submitted${ok < report.entries.length ? tr`, ${report.entries.length - ok} not submitted` : ''}`,
    rows(list),
  );
}

/** The same bot and model are verified only once, and the result is used for all selected tasks. */
async function batchModel(w: Web, list: Schedule[], name: string): Promise<BatchEntry[]> {
  const store = schedulesOf(w);
  const bots = botsOf(w);
  const verified = new Map<string, Promise<TurnModel | string>>();
  const check = (botId: string | undefined): Promise<TurnModel | string> => {
    const key = botId ?? FIRST;
    const hit = verified.get(key);
    if (hit) return hit;
    const b = bots.find((x) => x.id === botId);
    if (!b) return Promise.resolve(tr`The bot of this task was deleted`);
    const p = tryModel(w.state, { settings: withModel(b.settings, name, {}) }).then((r) => {
      if ('bad' in r) return explainModelBad(b, r.bad.text);
      return { name, ...(r.images === undefined ? {} : { images: r.images }) };
    });
    verified.set(key, p);
    return p;
  };
  const entries: BatchEntry[] = [];
  for (const s of list) {
    const title = scheduleTitle(s);
    if (!s.spec) {
      entries.push({ id: s.id, title, ok: false, note: tr`Not confirmed yet, so the model cannot be set` });
      continue;
    }
    if (!name) {
      store.wish(s.id, 'model', tr`Admin`);
      entries.push({ id: s.id, title, ok: true, note: tr`Submitted: use the bot's model` });
      continue;
    }
    const res = await check(scheduleBot(s));
    if (typeof res === 'string') {
      entries.push({
        id: s.id,
        title,
        ok: false,
        note: tr`The model did not pass the verification: ${res}`,
        retry: { pick: String(s.id), what: 'model', model: name },
      });
      continue;
    }
    store.wish(s.id, 'model', tr`Admin`, { model: res });
    entries.push({ id: s.id, title, ok: true, note: tr`The model ${name} is verified and will be changed shortly` });
  }
  return entries;
}

function batchPauseOne(w: Web, s: Schedule): BatchEntry {
  const title = scheduleTitle(s);
  if (s.state !== 'active' && s.state !== 'asking')
    return {
      id: s.id,
      title,
      ok: false,
      note: tr`It is not enabled or waiting for approval, so there is nothing to pause`,
    };
  schedulesOf(w).wish(s.id, 'pause', tr`Admin`);
  return { id: s.id, title, ok: true, note: tr`Submitted: pause` };
}

function batchMoveOne(w: Web, s: Schedule, hall: string | undefined, allowEnable: boolean): BatchEntry {
  const title = scheduleTitle(s);
  if (!hall) return { id: s.id, title, ok: false, note: tr`No team group has been chosen yet` };
  if (!s.spec) return { id: s.id, title, ok: false, note: tr`Not confirmed yet, so it cannot be moved` };
  if (s.movedTo === hall || (!s.movedTo && s.home.space === hall))
    return { id: s.id, title, ok: false, note: tr`It is already in the team group` };
  const bot = scheduleBot(s);
  const needsHost = needsBotEnable(w, hallOf(s, hall), bot);
  if (needsHost && !allowEnable)
    return {
      id: s.id,
      title,
      ok: false,
      note: tr`The bot "${botTitle(w, bot)}" is not enabled in the team group (this applies to the whole group). Confirm enabling it and retry`,
      retry: { pick: String(s.id), what: 'move', allowEnable: '1' },
    };
  const change: WishFor = { target: hall, allowEnable: !needsHost || allowEnable };
  schedulesOf(w).wish(s.id, 'move', tr`Admin`, change);
  const extra = `${s.home.private ? tr` (tasks from a private chat need the consent of the person who arranged them)` : ''}${needsHost ? tr` (enabling the bot in the team group was confirmed)` : ''}`;
  return { id: s.id, title, ok: true, note: tr`Submitted: move${extra}` };
}

function batchBotOne(w: Web, s: Schedule, botArg: string, allowEnable: boolean): BatchEntry {
  const title = scheduleTitle(s);
  const targetBot = botsOf(w).find((b) => (b.id ?? FIRST) === botArg);
  if (!targetBot) return { id: s.id, title, ok: false, note: tr`The chosen bot does not exist` };
  if (!s.spec) return { id: s.id, title, ok: false, note: tr`Not confirmed yet, so the bot cannot be changed` };
  if (scheduleBot(s) === targetBot.id) return { id: s.id, title, ok: false, note: tr`It already runs with this bot` };
  const needsHost = !isPrivateDest(s) && needsBotEnable(w, placeOf(s), targetBot.id);
  if (needsHost && !allowEnable)
    return {
      id: s.id,
      title,
      ok: false,
      note: tr`The bot "${botTitle(w, targetBot.id)}" is not enabled in the group it runs in (this applies to the whole group). Confirm enabling it and retry`,
      retry: { pick: String(s.id), what: 'bot', bot: botArg, allowEnable: '1' },
    };
  schedulesOf(w).wish(s.id, 'bot', tr`Admin`, { bot: targetBot.id, allowEnable: !needsHost || allowEnable });
  return { id: s.id, title, ok: true, note: tr`Submitted: change to "${botTitle(w, targetBot.id)}"` };
}

function batchSimple(
  w: Web,
  list: Schedule[],
  what: 'pause' | 'move' | 'bot',
  botArg: string,
  allowEnable: boolean,
): BatchEntry[] {
  const hall = schedulesOf(w).hall();
  if (what === 'pause') return list.map((s) => batchPauseOne(w, s));
  if (what === 'move') return list.map((s) => batchMoveOne(w, s, hall, allowEnable));
  return list.map((s) => batchBotOne(w, s, botArg, allowEnable));
}

export const batchActs: Record<string, Act> = {
  'schedule-batch': async (w, f) => {
    const what = (['pause', 'move', 'bot', 'model'] as const).find((x) => x === f.get('what'));
    const ids = f.all('pick').map(Number).filter(Boolean);
    if (!what) return { bad: tr`Choose an action.` };
    if (!ids.length) return { bad: tr`Select at least one scheduled task.` };
    const store = schedulesOf(w);
    const list = ids.flatMap((id) => {
      const s = store.get(id);
      return s && s.state !== 'deleted' ? [s] : [];
    });
    if (!list.length) return { bad: tr`The selected scheduled tasks no longer exist.` };
    const allowEnable = f.get('allowEnable') === '1';
    const why = (s: Schedule) => (what === 'pause' ? undefined : onlyOwner(s));
    const open = list.filter((s) => !why(s));
    const entries = [
      ...(what === 'model'
        ? await batchModel(w, open, f.get('model'))
        : batchSimple(w, open, what, f.get('bot'), allowEnable)),
      ...list.flatMap((s) => {
        const note = why(s);
        return note ? [{ id: s.id, title: scheduleTitle(s), ok: false, note }] : [];
      }),
    ];
    const ok = entries.filter((e) => e.ok).length;
    const keep = { batchResult: JSON.stringify({ what, entries } satisfies BatchReport) };
    if (!ok) return { go: 'schedules', bad: tr`${LABELS[what]}: nothing was submitted; the reasons are below.`, keep };
    return {
      go: 'schedules',
      good: tr`${LABELS[what]}: ${ok} submitted${ok < entries.length ? tr`; the reasons for the other ${entries.length - ok} are below` : ''}.`,
      keep,
    };
  },
};

/**
 * After the team group was changed, lists the tasks still in the old one and offers to move all of them with one click.
 */
export function migrateOldHall(old: Schedule[]): Html | false {
  if (!old.length) return false;
  return form(
    'schedule-batch',
    tr`Submitting the move`,
    html`<input type="hidden" name="what" value="move">${old.map((s) => html`<input type="hidden" name="pick" value="${s.id}">`)}`,
    html`<p class="soft small">${trHtml`Scheduled tasks still running in the old team group (${old.length}): ${old.map((s) => scheduleTitle(s)).join(tr`, `)}. They stay there unless you move them.`}</p>`,
    html`<div class="acts">${button(tr`Move all to the current team group (${old.length})`, 'quiet mini')}</div>`,
  );
}
