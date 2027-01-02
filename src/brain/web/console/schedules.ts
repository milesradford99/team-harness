// Scheduled tasks (D-101): what members have arranged, when the next run is and how the last ones went; those that were
// moved, in which team group.
// The admin console can stop and run them and change the bot and model; content and times are changed in the chat by
// the person who arranged them, since changing them here would be speaking for them (INV-15).

import { plural, tr } from '../../../lang/index.ts';
import {
  autoPaused,
  groupOf,
  type PastTurn,
  type Run,
  runText,
  type Schedule,
  STATE_TEXT,
  scheduleBot,
  scheduleDest,
  scheduleTitle,
  triggerOf,
  whenText,
} from '../../../session/index.ts';
import { botsOf, botTitle } from '../bots.ts';
import { grantsOf, type Part, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { FIRST, historyOf, isGroup, keyOf, schedulesOf, turnsOf } from '../data.ts';
import { groupsOf } from '../groups-list.ts';
import { type Html, html, table, trHtml, when } from '../html.ts';
import { alert, button, field, form, later, more, select } from '../ui.ts';
import {
  block,
  card,
  chip,
  empty,
  facts,
  filters,
  Names,
  pad,
  pageOf,
  pager,
  pickOne,
  search,
  toTurn,
} from './parts.ts';
import { batchBar, batchResult, migrateOldHall } from './schedule-batch.ts';
import { DOING, moving, stateMenu, watchBox } from './schedule-menu.ts';
import { botMenu } from './schedule-setup.ts';

/** Where it was arranged. */
export const homeOf = (s: Schedule) => groupOf(s.owner.channel, s.home);
/** Where it runs after a move. */
export const hallOf = (s: Schedule, space: string) => groupOf(s.owner.channel, { space, thread: '' });
/** Where it runs: the team group if moved; for a private one whose bot was changed, the new private chat. */
export const placeOf = (s: Schedule) => groupOf(s.owner.channel, scheduleDest(s));
/** The content on the page: the draft if it was never confirmed. */
export const specOf = (s: Schedule) => s.spec ?? s.draft;

const TONE = { draft: 'off', asking: 'warn', active: 'ok', ended: 'off', deleted: 'off' } as const;
export function stateChip(s: Schedule): Html {
  if (s.state === 'paused') return autoPaused(s) ? chip('bad', tr`Paused automatically`) : chip('off', tr`Paused`);
  return chip(TONE[s.state], STATE_TEXT[s.state]);
}

export const nextText = (s: Schedule) => {
  if (s.state === 'asking') return tr`starts once approved`;
  if (s.state === 'active' && s.spec && triggerOf(s.spec.when)) return tr`when a message matches`;
  return s.nextAt ? `${when(s.nextAt)}${s.skip ? tr` (will be skipped)` : ''}` : '–';
};

type Tone = 'ok' | 'warn' | 'bad' | 'off';
const RUN_TONE: Record<Run['state'], Tone> = {
  ...{ running: 'warn', waiting: 'warn', done: 'ok', quiet: 'ok' },
  ...{ failed: 'bad', stopped: 'off', missed: 'off', skipped: 'off' },
};
export const runChip = (r: Run) => chip(RUN_TONE[r.state], runText({ ...r, note: '' }));

/**
 * The last runs, oldest on the left; pointing at one shows when it was and how it went. Below is the last one, linked
 * to its session.
 */
function lately(runs: Run[], turns: PastTurn[]): Html | string {
  const [last] = runs;
  if (!last) return '–';
  const said = (r: Run) => `${when(r.plannedAt)} ${runText(r)}`;
  const label = tr`Last ${runs.length} ${plural(runs.length, 'run')}: ${runs.map((r) => runText({ ...r, note: '' })).join(tr`, `)}`;
  const turn = turns.find((t) => t.id === last.turnId);
  const text = `${when(last.startedAt)} ${runText({ ...last, note: '' })}`;
  return html`<span class="last" role="img" aria-label="${label}">${runs.toReversed().map((r) => html`<i class="${RUN_TONE[r.state]}" title="${said(r)}"></i>`)}</span><div class="small keep">${turn ? html`<a class="soft" href="${toTurn(turn)}">${text}</a>` : html`<span class="soft">${text}</span>`}</div>`;
}

const STATES: [string, string][] = (['active', 'asking', 'paused', 'draft', 'ended'] as const).map((s) => [
  s,
  STATE_TEXT[s],
]);
/** What needs attention first, the rest by the time of the next run. */
const urgent = (s: Schedule) => (s.asked?.length ? 0 : autoPaused(s) ? 1 : 2);
const soonest = (s: Schedule) => s.nextAt ?? Number.MAX_SAFE_INTEGER;

const placed = (names: Names, s: Schedule) => {
  const home = names.link(homeOf(s));
  return s.movedTo
    ? html`${names.link(placeOf(s))}<div class="soft small">${trHtml`originally in ${s.home.private ? tr`a private chat` : names.of(homeOf(s))}`}</div>`
    : home;
};

export const schedulesPage: View = (w, v): Screen => {
  const { q } = v;
  const store = schedulesOf(w);
  const names = new Names(w);
  const wishes = store.wishes();
  const all = store.all();
  const get = (k: string) => q.get(k)?.trim() ?? '';
  const f = { text: get('text').toLowerCase(), state: get('state'), group: get('group'), bot: get('bot') };
  const found = all
    .filter(
      (s) =>
        (!f.state || s.state === f.state) &&
        (!f.group || placeOf(s) === f.group) &&
        (!f.bot || (scheduleBot(s) ?? FIRST) === f.bot) &&
        `${scheduleTitle(s)}\n${specOf(s)?.what}`.toLowerCase().includes(f.text),
    )
    .sort((a, b) => urgent(a) - urgent(b) || soonest(a) - soonest(b));
  const { list, at } = pageOf(found, q);
  const runsOf = new Map(list.map((s) => [s.id, store.runs(s.id, 7)]));
  const turns = turnsOf(w, { ids: [...runsOf.values()].flatMap((runs) => runs[0]?.turnId ?? []) });
  const rows = list.map((s) => {
    const spec = specOf(s);
    const runs = runsOf.get(s.id) ?? [];
    const held = wishes.find((x) => x.scheduleId === s.id && x.trouble);
    const now = moving(w, s, runs[0]) ?? (held ? tr`Not done yet: ${DOING[held.what]}: ${held.trouble}` : s.why);
    return [
      html`<label class="tick"><input type="checkbox" name="pick" value="${s.id}" form="sched-batch" aria-label="${tr`Select ${scheduleTitle(s)}`}"></label>`,
      html`<a class="clip" href="schedules/${s.id}">${scheduleTitle(s)}</a><div class="soft small">${trHtml`${names.link(keyOf(s.owner))}, ${spec && whenText(spec.when)}`}</div>`,
      html`<span class="keep">${nextText(s)}</span>`,
      placed(names, s),
      botMenu(w, s, names),
      lately(runs, turns),
      html`${stateMenu(w, s, names)}${now && html`<div class="soft small clip brief">${now}</div>`}`,
    ];
  });
  const places = [...new Set(all.map(placeOf))].map((k): [string, string] => [k, names.of(k)]);
  const bots = botsOf(w).map((b): [string, string] => [b.id ?? FIRST, botTitle(w, b.id)]);
  const none = all.length
    ? empty(tr`No scheduled tasks match`)
    : empty(
        tr`No scheduled tasks yet`,
        tr`Members arrange one by telling the bot in the chat, such as "every day at 9…".`,
      );
  return {
    title: tr`Scheduled tasks`,
    lead: tr`The scheduled tasks members have arranged. Click the state to run, pause, move or delete one, or the bot to change the bot and model. The content and times are changed by the person who arranged it.`,
    at: 'schedules',
    body: html`${watchBox(w, list, q)}${batchResult(w, v)}${filters(
      'schedules',
      search('text', get('text'), tr`Search names and content`),
      pickOne('state', tr`All states`, STATES, f.state),
      pickOne('group', tr`All groups`, places, f.group),
      bots.length > 1 && pickOne('bot', tr`All bots`, bots, f.bot),
    )}<form id="sched-batch" method="post" action="do/schedule-batch" data-busy="${tr`Submitting several`}"></form>${block(table(['', tr`Name`, tr`Next run`, tr`Runs in`, tr`Bot`, tr`Last 7 runs`, tr`Status`], rows, none), found.length > 0 && pager('schedules', q, at, found.length))}
${batchBar(w, list)}
${card(tr`Team group`, hallCard(w, names, all))}`,
  };
};

function hallCard(w: Web, names: Names, all: Schedule[]): Html {
  const channel = settingsOf(w)?.channel ?? 'terminal';
  const space = schedulesOf(w).hall();
  const moved = all.filter((s) => s.movedTo).length;
  const old = space ? all.filter((s) => s.movedTo && s.movedTo !== space) : [];
  const about = facts([
    [tr`Current group`, space ? names.link(`${channel}:${space}`) : tr`not chosen`],
    [
      tr`Purpose`,
      tr`Scheduled tasks moved here open a new thread in this group for each run, and all members of the group can see it.`,
    ],
    ...(space ? [[tr`Moved here`, tr`${moved} scheduled ${plural(moved, 'task')}`] as [string, string]] : []),
  ]);
  return pad(
    about,
    space && migrateOldHall(old),
    more(space ? tr`Change` : tr`Choose a group`, later('schedule-hall', tr`Reading the list of groups`)),
  );
}

/**
 * Groups that can be the team group: enabled, without external members, and without sensitive resources or tools of
 * their own. The service checks again when a task is really moved.
 */
async function candidates(w: Web): Promise<[string, string][]> {
  const { exclusive } = grantsOf(w);
  if (settingsOf(w)?.channel !== 'feishu') {
    const edges = historyOf(w).current();
    const open = edges.filter((e) => e.relation === 'reader' && e.object === 'set:business').map((e) => e.subject);
    const keys = [...new Set(open.map((s) => s.slice('group:'.length)))].filter((k) => isGroup(k) && !exclusive(k));
    return keys.map((k) => [k.slice(k.indexOf(':') + 1), new Names(w).of(k)]);
  }
  const groups = await groupsOf(w);
  return groups
    .filter((g) => !g.external && g.bots.some((b) => b.open) && !exclusive(`feishu:${g.id}`))
    .map((g) => [g.id, g.name]);
}

export const hallPart: Part = async (w) => {
  const got = await candidates(w).catch((e: Error) => e);
  if (got instanceof Error) return alert('bad', tr`Cannot read the list of groups: ${got.message}`);
  const now = schedulesOf(w).hall() ?? '';
  const pick = form(
    'schedule-hall',
    tr`Saving`,
    html`<div class="line">${select('space', tr`Enabled groups`, got, now)}${button(tr`Save`)}</div><p class="hint">${tr`Scheduled tasks that were moved still run in the previous team group; move them again one by one to change that. External groups and groups that can read sensitive resources or use tools limited to named groups are not listed.`}</p>`,
  );
  const make = form(
    'schedule-hall-new',
    tr`Creating`,
    html`<div class="line">${field('name', tr`Group name`, { value: tr`Team group` })}${button(tr`Create and use it`, 'quiet')}</div>`,
  );
  const feishu = settingsOf(w)?.channel === 'feishu';
  return html`${got.length ? pick : html`<p class="soft">${tr`There is no group to choose.`}</p>`}${feishu && more(tr`Create a new group`, make)}`;
};
