// What an admin can do with a scheduled task: run, pause, move, delete. A menu in the list and buttons on the detail
// page, with the consequences in the same words.
// A click only writes the next request, which the service carries out; when it is done or has run, the page replaces
// itself.

import { tr } from '../../../lang/index.ts';
import {
  onlyOwner,
  type Run,
  type Schedule,
  scheduleBot,
  scheduleTitle,
  triggerOf,
  type WishKind,
  whyNoRunFor,
} from '../../../session/index.ts';
import { botTitle } from '../bots.ts';
import type { Part, Web } from '../context.ts';
import { historyOf, keyOf, schedulesOf } from '../data.ts';
import { type Html, html } from '../html.ts';
import { confirm, item, menu, press, renew } from '../ui.ts';
import type { Names } from './parts.ts';
import { hallOf, placeOf, stateChip } from './schedules.ts';

export const DOING: Record<WishKind, string> = {
  ...{ pause: tr`pause`, delete: tr`delete`, move: tr`move`, back: tr`move back` },
  ...{ run: tr`run`, bot: tr`change the bot`, model: tr`change the model` },
};
export const DROP_NOTE = tr`This cannot be undone. The access granted to it is withdrawn and the person who arranged it is told. The records of its runs are kept.`;

export interface Doable {
  what: 'run' | 'pause' | 'move' | 'back';
  label: string;
  note: string;
  /** This action enables a bot in a whole group, which an admin has to confirm explicitly. */
  needsEnable?: boolean;
}

/** Whether this bot, which is not the first, is not enabled in that group yet (D-88). */
export const needsBotEnable = (w: Web, groupKey: string, bot: string | undefined): boolean =>
  !!bot &&
  !historyOf(w)
    .current()
    .some((e) => e.relation === 'uses' && e.subject === `group:${groupKey}` && e.object === `bot:${bot}`);

/** What can be done now, except deleting; it cannot be moved before a team group is chosen. */
export function doable(w: Web, s: Schedule, names: Names): Doable[] {
  const store = schedulesOf(w);
  const hall = store.hall();
  const own = tr`${names.of(keyOf(s.owner))}, who arranged it,`;
  const list: Doable[] = [];
  // One that waits for messages stays in the group where they are posted (D-135).
  const stays = !!s.spec && !!triggerOf(s.spec.when);
  if (!whyNoRunFor(s, !!store.current(s.id)))
    list.push({
      ...{ what: 'run', label: tr`Run it now` },
      note: tr`Runs once with the identity and access of ${own} with the content they confirmed, and sends the result to ${names.of(placeOf(s))}. The schedule itself is not affected, and the person who arranged it is told.`,
    });
  if (s.state === 'active' || s.state === 'asking')
    list.push({
      ...{ what: 'pause', label: tr`Pause` },
      note: tr`It no longer runs automatically, and the person who arranged it is told. ${own} or an admin can resume it.`,
    });
  if (s.spec && !stays && hall && s.movedTo !== hall && s.home.space !== hall && !onlyOwner(s)) {
    const bot = scheduleBot(s);
    const willHost = needsBotEnable(w, hallOf(s, hall), bot);
    const hostNote = willHost
      ? tr`, and the bot "${botTitle(w, bot)}" is enabled in "${names.of(hallOf(s, hall))}" (this applies to the whole group: all its members can use it)`
      : '';
    list.push({
      ...{ what: 'move', label: tr`Move to the team group`, ...(willHost ? { needsEnable: true } : {}) },
      note: tr`From now on the result of every run is sent to "${names.of(hallOf(s, hall))}", where all members of the group can see it. ${s.home.private ? tr`It was arranged in a private chat, so ${own} has to agree in person. ` : ''}The person who arranged it and the bot are added to the group if they are not in it${hostNote}.`,
    });
  }
  if (s.spec && !stays && s.movedTo) {
    const bot = scheduleBot(s);
    const willHost = !s.home.private && needsBotEnable(w, groupOfHome(s), bot);
    list.push({
      what: 'back',
      label: tr`Move back to the original chat`,
      ...(willHost ? { needsEnable: true } : {}),
      note: tr`From now on the result of every run is sent to the chat where it was arranged. ${willHost ? tr`The bot "${botTitle(w, bot)}" is also enabled in the original group (this applies to the whole group).` : ''}`,
    });
  }
  return list;
}

const groupOfHome = (s: Schedule) => `${s.owner.channel}:${s.home.space}`;

/**
 * The state cell: opens a menu with these actions. If a bot is enabled for a whole group, that is confirmed explicitly
 * and sent as allowEnable=1.
 */
export function stateMenu(w: Web, s: Schedule, names: Names): Html {
  const id = String(s.id);
  const items = doable(w, s, names).map((d) => {
    const fields = { id, what: d.what, ...(d.needsEnable ? { allowEnable: '1' } : {}) };
    if (d.needsEnable) {
      const go = press('schedule-wish', tr`${d.label} and enable the bot`, { kind: 'mini', with: fields });
      return html`<details class="careful"><summary>${d.label}</summary>${confirm(d.note, go)}</details>`;
    }
    return item('schedule-wish', d.label, d.note, fields, tr`Submitting`);
  });
  const drop = press('schedule-wish', tr`Delete`, { kind: 'no mini', with: { id, what: 'delete' } });
  const body = html`${items}${items.length > 0 && html`<hr>`}${confirm(DROP_NOTE, drop)}`;
  return menu(`act-${id}`, tr`Actions for ${scheduleTitle(s)}`, stateChip(s), body);
}

/** What is changing: clicked but not done yet, about to run or running. undefined if there is nothing. */
export function moving(w: Web, s: Schedule, last: Run | undefined): string | undefined {
  const wish = schedulesOf(w)
    .wishes()
    .find((x) => x.scheduleId === s.id && (x.state === 'pending' || x.state === 'cancelling'));
  if (wish?.state === 'cancelling') return tr`Taking back: ${DOING[wish.what]}`;
  if (wish && wish.what !== 'run') return tr`In progress: ${DOING[wish.what]}`;
  if (wish || (s.runFirst && s.state !== 'asking')) return tr`About to start`;
  return last?.state === 'running' ? tr`Running now` : undefined;
}

/** How far these tasks are, to see whether something changed. */
function stageOf(w: Web, ids: number[]): string {
  const store = schedulesOf(w);
  return ids
    .map((id) => {
      const s = store.get(id);
      const [last] = store.runs(id, 1);
      if (!s || s.state === 'deleted') return `${id}-gone`;
      return [id, s.state, moving(w, s, last) ?? '', last?.id ?? 0, last?.state ?? ''].join('-');
    })
    .join('_');
}

/**
 * If something is changing, looks every now and then and replaces the page when it changed. q: the present filter of
 * the list.
 */
export function watchBox(w: Web, list: Schedule[], q?: URLSearchParams): Html | false {
  const store = schedulesOf(w);
  const ids = list.filter((s) => moving(w, s, store.runs(s.id, 1)[0])).map((s) => s.id);
  if (!ids.length) return false;
  const ask = new URLSearchParams(q);
  ask.set('ids', ids.join('.'));
  ask.set('was', stageOf(w, ids));
  if (!q) ask.set('one', '1');
  return renew(`schedule-watch?${ask}`);
}

export const scheduleWatch: Part = (w, { q }) => {
  const ids = (q.get('ids') ?? '').split('.').map(Number).filter(Boolean);
  if (!ids.length || stageOf(w, ids) === q.get('was')) return html``;
  if (q.get('one')) return { go: `schedules/${ids[0]}` };
  const back = new URLSearchParams(q);
  for (const k of ['ids', 'was']) back.delete(k);
  return { go: back.size ? `schedules?${back}` : 'schedules' };
};
