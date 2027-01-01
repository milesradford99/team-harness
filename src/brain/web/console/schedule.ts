// A scheduled task (D-101, D-103): what it does, where it can write and its runs. Running, pausing, deleting and moving
// only write the next request, which the service carries out,
// and the reason is shown here if it failed; withdrawing access granted to it takes effect right here.
import type { ResourceRef } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import type { Edge } from '../../../policy/index.ts';
import {
  type PastTurn,
  type Run,
  reportText,
  runText,
  type Schedule,
  STATE_TEXT,
  scheduleBot,
  scheduleTitle,
  type Wish,
  type WishKind,
  whenText,
  whyNoRunFor,
} from '../../../session/index.ts';
import { botTitle } from '../bots.ts';
import { type Act, grantsOf, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { DAY, historyOf, keyOf, schedulesOf, turnsOf, usageOf } from '../data.ts';
import { newGroup } from '../groups-list.ts';
import { type Html, html, type Part, stamp, table, trHtml, when } from '../html.ts';
import { alert, careful, press, rows } from '../ui.ts';
import { card, empty, facts, money, Names, pad, stats, toTurn } from './parts.ts';
import { itemRow, scheduleItems } from './pending.ts';
import { batchActs } from './schedule-batch.ts';
import { DOING, DROP_NOTE, doable, needsBotEnable, watchBox } from './schedule-menu.ts';
import { setupActs, setupCard } from './schedule-setup.ts';
import { hallOf, homeOf, nextText, placeOf, runChip, specOf, stateChip } from './schedules.ts';

/** What was granted to it, whatever version of its content that was for. */
const edgesOf = (w: Web, s: Schedule) =>
  historyOf(w)
    .current()
    .filter((e) => e.subject.startsWith(`job:${s.id}.`));

const took = ({ startedAt, endedAt }: Run) => {
  if (!endedAt) return undefined;
  const s = Math.round((endedAt - startedAt) / 1000);
  return s < 60 ? tr`${s}s` : tr`${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

/** The turn of each run and what its whole thread cost. */
function costs(w: Web, runs: Run[]) {
  const turns = new Map(turnsOf(w, { ids: runs.flatMap((r) => r.turnId ?? []) }).map((t) => [t.id, t]));
  const sessionKeys = [...turns.values()].map((t) => t.sessionKey);
  const usage = Map.groupBy(usageOf(w, { sessionKeys }), (u) => u.sessionKey);
  const of = new Map<number, { turn: PastTurn; cost: number | undefined; currency: string }>();
  for (const r of runs) {
    const turn = turns.get(r.turnId ?? 0);
    if (!turn) continue;
    const known = (usage.get(turn.sessionKey) ?? []).filter((u) => u.cost !== undefined);
    const cost = known.length ? known.reduce((n, u) => n + (u.cost ?? 0), 0) : undefined;
    of.set(r.id, { turn, cost, currency: known[0]?.currency ?? '' });
  }
  return of;
}

type Costs = ReturnType<typeof costs>;

function summary(s: Schedule, runs: Run[], spent: Costs): Html {
  const month = runs.filter((r) => r.plannedAt > Date.now() - 30 * DAY);
  const ran = month.filter((r) => r.turnId !== undefined && r.endedAt);
  const failed = month.filter((r) => r.state === 'failed').length;
  const mean = ran.length ? ran.reduce((n, r) => n + ((r.endedAt ?? 0) - r.startedAt), 0) / ran.length : 0;
  const known = month.flatMap((r) => spent.get(r.id) ?? []).filter((c) => c.cost !== undefined);
  const cost = known.reduce((n, c) => n + (c.cost ?? 0), 0);
  const spec = specOf(s);
  return stats([
    { label: tr`Next run`, value: nextText(s), note: spec && whenText(spec.when) },
    {
      label: tr`Last 30 days`,
      value: tr`Runs: ${month.length}`,
      note: tr`${ran.length - failed} ended normally, ${failed} failed`,
    },
    { label: tr`Average duration`, value: ran.length ? tr`${Math.max(1, Math.round(mean / 60_000))}m` : '–' },
    { label: tr`Cost in the last 30 days`, value: known.length ? money(cost, known[0]?.currency ?? '') : '–' },
  ]);
}

const resOf = (r: ResourceRef) => `${r.system}/${r.name}`;

function permissions(names: Names, s: Schedule, edges: Edge[]): Html {
  const asked = new Set(s.asked?.map(resOf));
  const mine = (specOf(s)?.writes ?? []).map((r) => {
    const e = edges.find((x) => x.object === `res:${resOf(r)}`);
    const from: Part = e
      ? html`${trHtml`${names.link(e.by)} approved it for this scheduled task at ${when(e.at)}`}<div class="soft small">${tr`No longer valid once the task is deleted or what it does is changed`}</div>`
      : asked.has(resOf(r))
        ? tr`Waiting for the approval of an admin`
        : tr`Uses the access of the person who arranged it; without that, an approval is needed`;
    const warning = tr`It is withdrawn at once, and later writes need a new approval.`;
    const drop =
      e && press('schedule-revoke', tr`Revoke`, { kind: 'no mini', with: { id: String(s.id), edge: String(e.id) } });
    return [names.thing(`res:${resOf(r)}`), tr`Write`, from, drop && careful(tr`Revoke`, warning, drop)];
  });
  return html`${table([tr`Resource`, tr`Access`, tr`Source`, ''], mine, empty(tr`Does not write to any repository`))}${pad(html`<p class="soft small">${tr`It can read the same as the chat it runs in.`}</p>`)}`;
}

function history(runs: Run[], spent: Costs): Html {
  const rows = runs.map((r) => {
    const c = spent.get(r.id);
    const said = r.note || runText({ ...r, note: '' });
    const late = r.turnId !== undefined && r.startedAt - r.plannedAt > 10 * 60_000;
    return [
      stamp(r.plannedAt),
      html`${c ? html`<a class="clip" href="${toTurn(c.turn)}">${said}</a>` : html`<span class="soft">${said}</span>`}${late && html`<div class="soft small">${trHtml`caught up at ${when(r.startedAt)}`}</div>`}${r.fallback && html`<div class="soft small">${tr`The team group was not available, so it ran in the original chat`}</div>`}`,
      (r.turnId !== undefined && took(r)) || '–',
      c?.cost === undefined ? '–' : money(c.cost, c.currency),
      runChip(r),
    ];
  });
  return table([tr`Planned for`, tr`Result`, tr`Duration`, tr`Cost`, tr`Status`], rows, empty(tr`It has not run yet`));
}

/** Clicked but not done yet, waiting or failed; can be retried, sent again and taken back. */
const pending = (wish: Wish) => {
  if (wish.state === 'pending')
    return alert(
      'warn',
      tr`In progress: ${DOING[wish.what]}. The page updates when it is done. If the service is not running, this happens after it starts.`,
    );
  if (wish.state === 'cancelling')
    return alert('warn', tr`Taking back: ${DOING[wish.what]}. The page updates when it is done.`);
  const withBase = { id: String(wish.scheduleId), what: wish.what };
  const retry = press('schedule-wish-op', wish.state === 'waiting' ? tr`Send again` : tr`Retry`, {
    kind: 'quiet mini',
    with: { ...withBase, op: 'retry' },
  });
  const drop = press('schedule-wish-op', wish.state === 'waiting' ? tr`Take back` : tr`Ignore`, {
    kind: 'quiet mini',
    with: { ...withBase, op: 'cancel' },
  });
  return alert(
    wish.state === 'waiting' ? 'warn' : 'bad',
    html`<div>${trHtml`Not done yet: ${DOING[wish.what]} (submitted ${when(wish.at)}): ${wish.trouble}.`}</div><div class="acts">${retry}${drop}</div>`,
  );
};

function buttons(w: Web, s: Schedule, names: Names): Html | undefined {
  if (s.state === 'deleted') return undefined;
  const act = (what: string, label: string, note: string, kind = 'mini', needsEnable = false) => {
    const fields = { id: String(s.id), what, ...(needsEnable ? { allowEnable: '1' } : {}) };
    const go = press('schedule-wish', needsEnable ? tr`${label} and enable the bot` : label, { kind, with: fields });
    return careful(label, note, go);
  };
  const pick =
    s.spec &&
    !schedulesOf(w).hall() &&
    html`<a class="btn quiet" href="schedules">${tr`Choose a team group and move it there`}</a>`;
  return html`${doable(w, s, names).map((d) => act(d.what, d.label, d.note, 'mini', !!d.needsEnable))}${pick}${act('delete', tr`Delete`, DROP_NOTE, 'no mini')}`;
}

export const schedulePage: View = (w, { rest = '' }): Screen | undefined => {
  const store = schedulesOf(w);
  const s = /^\d+$/.test(rest) ? store.get(Number(rest)) : undefined;
  if (!s) return undefined;
  const names = new Names(w);
  const runs = store.runs(s.id, 200);
  const spent = costs(w, runs);
  const spec = specOf(s);
  const act = buttons(w, s, names);
  const pendings = scheduleItems(s);
  const place = html`${trHtml`${names.link(placeOf(s))}, a new thread each time`}${s.movedTo && html`<div class="soft small">${trHtml`Arranged in ${names.of(homeOf(s))} and moved`}</div>`}`;
  return {
    title: scheduleTitle(s),
    at: 'schedules',
    up: ['schedules', tr`Scheduled tasks`],
    lead: trHtml`Arranged by ${names.of(keyOf(s.owner))} in ${names.of(homeOf(s))}, run by ${botTitle(w, scheduleBot(s))}`,
    ...(act ? { actions: act } : {}),
    body: html`${watchBox(w, [s])}${store
      .wishes()
      .filter((x) => x.scheduleId === s.id)
      .map(
        pending,
      )}${pendings.length > 0 && card(tr`To do`, rows(pendings.map((x) => itemRow(w, names, x))))}${s.why && !pendings.some((x) => x.kind === 'resume') && alert(s.auto ? 'bad' : 'warn', tr`${STATE_TEXT[s.state]}: ${s.why}`)}
${summary(s, runs, spent)}
${card(
  tr`Content`,
  pad(
    facts([
      [tr`Status`, stateChip(s)],
      [tr`What it does`, html`<blockquote>${spec?.what}</blockquote>`],
      [tr`Result`, spec ? reportText(spec.quiet) : ''],
      [tr`Runs in`, place],
      ...(s.spec && s.draft
        ? [
            [
              tr`Pending change`,
              tr`A change is waiting to be confirmed by the person who arranged it; until then it runs with the present content`,
            ] as [string, string],
          ]
        : []),
    ]),
  ),
)}
${setupCard(w, s, names)}
${card(tr`Access`, permissions(names, s, edgesOf(w, s)))}
${card(tr`Runs`, history(runs.slice(0, 50), spent), runs.length > 50 && html`<span class="soft">${tr`The last 50`}</span>`)}`,
  };
};

const GONE = { go: 'schedules', bad: tr`This scheduled task does not exist or was deleted.` };
const WHAT = ['run', 'pause', 'delete', 'move', 'back'] as const;
const SAID = {
  run: tr`It will run once shortly; the result goes to a new thread, and the person who arranged it is told.`,
  pause: tr`It will be paused shortly, and the person who arranged it is told.`,
  delete: tr`It will be deleted shortly, and the person who arranged it is told.`,
  move: tr`It will be moved shortly. If it was arranged in a private chat, that person is asked first.`,
  back: tr`It will be moved back to the original chat shortly.`,
};

export const scheduleActs: Record<string, Act> = {
  ...setupActs,
  ...batchActs,
  'schedule-wish': (w, f) => {
    const store = schedulesOf(w);
    const s = store.get(Number(f.get('id')));
    const what = WHAT.find((x) => x === f.get('what'));
    if (!s || s.state === 'deleted' || !what) return GONE;
    const hall = store.hall();
    if (what === 'move' && !hall) return { go: 'schedules', bad: tr`Choose a team group first.` };
    const why = what === 'run' && whyNoRunFor(s, !!store.current(s.id));
    if (why) return { bad: tr`Not run: ${why}.` };
    const needHost =
      (what === 'move' && !!hall && needsBotEnable(w, hallOf(s, hall), scheduleBot(s))) ||
      (what === 'back' && !s.home.private && needsBotEnable(w, homeOf(s), scheduleBot(s)));
    const allowEnable = !needHost || f.get('allowEnable') === '1';
    store.wish(s.id, what, tr`Admin`, what === 'move' ? { target: hall, allowEnable } : { allowEnable });
    return { ...(what === 'delete' ? { go: 'schedules' } : {}), good: SAID[what] };
  },
  'schedule-wish-op': (w, f) => {
    const store = schedulesOf(w);
    const id = Number(f.get('id'));
    const what = (['pause', 'delete', 'move', 'back', 'run', 'bot', 'model'] as WishKind[]).find(
      (x) => x === f.get('what'),
    );
    const op = f.get('op');
    if (!id || !what || (op !== 'retry' && op !== 'cancel')) return { bad: tr`This action does not exist.` };
    if (op === 'retry') {
      store.retry(id, what);
      return { good: tr`Submitted again: ${DOING[what]}. The page updates when it is done.` };
    }
    store.cancel(id, what);
    return { good: tr`Taken back: ${DOING[what]}.` };
  },
  'schedule-revoke': (w, f) => {
    const s = schedulesOf(w).get(Number(f.get('id')));
    const edge = s && edgesOf(w, s).find((e) => String(e.id) === f.get('edge'));
    return edge
      ? { good: tr`${grantsOf(w).drop(edge.id)}, effective immediately.` }
      : { bad: tr`This permission no longer exists.` };
  },
  'schedule-hall': (w, f) => {
    const space = f.get('space');
    if (!space) return { bad: tr`Choose a group.` };
    schedulesOf(w).setHall(space);
    return { good: tr`The team group was chosen. Click "Move to the team group" on the page of a scheduled task.` };
  },
  'schedule-hall-new': async (w, f) => {
    if (settingsOf(w)?.channel !== 'feishu') return { bad: tr`Connect Feishu first.` };
    const name = f.get('name') || tr`Team group`;
    const { group, bad } = await newGroup(w, name);
    if (!group) return { bad: bad ?? tr`Cannot create the group.` };
    schedulesOf(w).setHall(group);
    return { good: tr`The group "${name}" was created and chosen as the team group.` };
  },
};
