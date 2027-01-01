// What is waiting for an admin, handled right in the admin console (D-112): approving writes and scheduled tasks,
// connecting configurations and computers, authorizing members, resuming scheduled tasks.
// Each is the card the admins get in private with the same content and buttons; a click writes a request that the
// service handles like a click on the card (local-clicks.ts).
// What a person has to decide in person (confirming a scheduled task, a transfer, pairing a computer) is not here.
import { setTimeout as delay } from 'node:timers/promises';
import { allowCard, ComputerStore } from '../../../computers/index.ts';
import type { Card, CardButton } from '../../../contracts/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import {
  adminMayResume,
  askCard,
  autoPaused,
  nextRun,
  type PastTurn,
  pausedCard,
  type Schedule,
  scheduleTitle,
  type Wait,
  waitOf,
} from '../../../session/index.ts';
import { Drafts } from '../../drafts.ts';
import { LocalClicks } from '../../local-clicks.ts';
import { cliUser } from '../../state.ts';
import { type Act, grantsOf, settingsOf, type Web } from '../context.ts';
import { DAY, historyOf, keyOf, latelyOf, schedulesOf } from '../data.ts';
import { type Html, html, type Part, trHtml, when } from '../html.ts';
import { icon } from '../icons.ts';
import { serviceOf } from '../running.ts';
import { careful, more, press, row } from '../ui.ts';
import { firstLine, type Names, toTurn } from './parts.ts';

export interface Item {
  kind: 'ticket' | 'schedule' | 'resume' | 'draft' | 'computer' | 'use';
  card: Card;
  /** Who, where and for which task, in front of the content of the card. */
  about?: (names: Names) => Part;
  /** Scheduled tasks an admin paused can be resumed, but nobody is urged to. */
  idle?: boolean;
}

/**
 * The service looks every 0.3 seconds, so there is normally a result within a second; if it is busy, waits at most this
 * long before answering, and a refresh shows the result.
 */
const WAIT_MS = 10_000;
/** Content with more characters than this is folded, so that one item does not fill the screen. */
const LONG = 400;

function tickets(w: Web, turns: PastTurn[]): Item[] {
  const history = historyOf(w);
  return history.waiting().flatMap((t): Item[] => {
    const card = history.card(t.id);
    const turn = turns.find((x) => x.id === t.turnId);
    const from = (names: Names) =>
      turn && trHtml`${names.link(turn.group)}, <a href="${toTurn(turn)}">${firstLine(turn.prompt)}</a>, `;
    const about = (names: Names) => trHtml`${names.link(keyOf(t.commander))}, ${from(names)}${when(t.createdAt)}`;
    return card ? [{ kind: 'ticket', card, about }] : [];
  });
}

/** What a scheduled task needs from an admin: approving writes, or resuming it. */
export function scheduleItems(s: Schedule): Item[] {
  const link = html`<a href="schedules/${s.id}">${tr`View the scheduled task`}</a>`;
  const about = (names: Names) => html`${trHtml`Scheduled by ${names.link(keyOf(s.owner))}, `}${link}`;
  if (!s.spec) return [];
  const out: Item[] = [];
  if (s.asked?.length)
    out.push({ kind: 'schedule', card: askCard(s, s.spec, s.asked, s.state === 'active'), about: () => link });
  if (adminMayResume(s) && nextRun(s.spec.when, Date.now()) !== undefined) {
    const title = tr`The scheduled task "${scheduleTitle(s)}": ${autoPaused(s) ? tr`Paused automatically` : tr`Paused`}`;
    const buttons: CardButton[] = [{ label: tr`Resume`, value: 'resume', style: 'primary' }];
    const card: Card = { id: pausedCard(s.id), tone: 'waiting', title, lines: [s.why ?? ''], panels: [], buttons };
    out.push({ kind: 'resume', card, about, idle: !autoPaused(s) });
  }
  return out;
}

const drafts = ({ state: { db, secrets } }: Web): Item[] =>
  new Drafts(db, secrets).waiting().map((card) => ({ kind: 'draft', card }));

const computers = (w: Web): Item[] =>
  settingsOf(w)?.computers
    ? new ComputerStore(w.state.db)
        .people()
        .filter((p) => p.state === 'asked')
        .map(({ person, name }) => {
          const [channel = '', ...id] = person.split(':');
          return { kind: 'computer', card: allowCard({ channel, id: id.join(':'), name }) };
        })
    : [];

export interface Held {
  turn: PastTurn;
  wait: Wait | undefined;
}

/**
 * Tasks that have not started and wait for someone, and what they wait for (not always for a group to be
 * enabled).
 */
export const heldOf = (w: Web, turns: PastTurn[]): Held[] =>
  turns.filter((t) => t.status === 'held').map((turn) => ({ turn, wait: waitOf(w.state.db, turn) }));

/** `use:computer:` waits for the computer's owner; an admin cannot click for them. */
const forPerson = ({ wait }: Held) => wait?.id.startsWith('use:') && !wait.id.startsWith('use:computer:');

function uses(w: Web, turns: PastTurn[]): Item[] {
  const waiting = Map.groupBy(heldOf(w, turns).filter(forPerson), (h) => h.wait?.id.slice('use:'.length) ?? '');
  // If already authorized, the service continues right away and no click is needed.
  const asking = [...waiting].filter(([who]) => !grantsOf(w).mayUse(who));
  return asking.map(([who, list]) => {
    const about = (names: Names) =>
      trHtml`${names.link(who)}, ${list.length} ${plural(list.length, 'task')} waiting to run`;
    return { kind: 'use', card: historyOf(w).useCard(who), about };
  });
}

export const pendingOf = (w: Web, turns: PastTurn[]): Item[] => [
  ...tickets(w, turns),
  ...schedulesOf(w).all().flatMap(scheduleItems),
  ...drafts(w),
  ...computers(w),
  ...uses(w, turns),
];

/** Everything that can be clicked on the card, including what is under "Long-term access". */
const buttonsOf = (c: Card) => [...c.buttons, ...c.panels.flatMap((p) => p.buttons ?? [])];
const KIND = { primary: 'mini', danger: 'no mini', quiet: 'quiet mini' } as const;

function oneButton(card: string, b: CardButton): Html {
  const go = (kind: string) => press('decide', b.label, { kind, with: { card, button: b.value } });
  const kind = b.style ? KIND[b.style] : 'quiet mini';
  return b.confirm ? careful(b.label, b.confirm, go(kind)) : go(kind);
}

/** The long-term choices are folded together, each with its consequences. */
const lasting = ({ id, panels }: Card): Html[] =>
  panels
    .filter((p) => p.buttons?.length)
    .map(
      (p) =>
        html`<details class="careful"><summary>${tr`Approve long-term`}${icon('right')}</summary><div class="small">${p.buttons?.map(
          (b) =>
            html`<div>${b.confirm}<div class="end">${press('decide', b.label, { kind: 'quiet mini', with: { card: id, button: b.value } })}</div></div>`,
        )}</div></details>`,
    );

export const actsOf = ({ card }: Item): Html =>
  html`<div class="acts">${card.buttons.map((b) => oneButton(card.id, b))}${lasting(card)}</div>`;

/** Clicked but not handled by the service yet, or without effect. */
export function clickedNote(w: Web, { card }: Item): Html | undefined {
  const c = new LocalClicks(w.state.db).last(card.id);
  if (!c || c.at < Date.now() - DAY || c.done?.ok) return undefined;
  if (c.done) return html`<p class="bad">${trHtml`The action at ${when(c.at)} was not completed: ${c.done.text}`}</p>`;
  const label = buttonsOf(card).find((b) => b.value === c.button)?.label ?? '';
  const then = serviceOf(w).state === 'on' ? tr`Working on it` : tr`It is handled once the service starts`;
  return html`<div>${trHtml`"${label}" was submitted. ${then}`}</div>`;
}

const linesOf = ({ lines }: Card): Part => {
  const all = html`${lines.map((l) => html`<div class="pre">${l}</div>`)}`;
  return lines.join('').length > LONG ? more(tr`All of the content`, all) : all;
};

/** One row for each item with the buttons below the content, so they can wrap on narrow screens. */
export function itemRow(w: Web, names: Names, item: Item): Html {
  const { card, about } = item;
  const note = html`${about && html`<div>${about(names)}</div>`}${linesOf(card)}${clickedNote(w, item)}${actsOf(item)}`;
  return row({ lamp: 'warn', title: card.title, note });
}

export const pendingActs: Record<string, Act> = {
  /** Only accepts the items listed now and their buttons: a request naming another card is refused. */
  decide: async (w, f) => {
    const item = pendingOf(w, latelyOf(w)).find((x) => x.card.id === f.get('card'));
    const button = item && buttonsOf(item.card).find((b) => b.value === f.get('button'));
    if (!button) return { bad: tr`This was already handled, or its content has changed.` };
    const clicks = new LocalClicks(w.state.db);
    const id = clicks.put(item.card.id, button.value, cliUser());
    if (serviceOf(w).state !== 'on')
      return { good: tr`"${button.label}" was submitted and is handled once the service starts.` };
    for (const until = Date.now() + WAIT_MS; Date.now() < until; await delay(100)) {
      const { done } = clicks.get(id) ?? {};
      if (!done) continue;
      if (!done.ok) return { bad: tr`${done.text}.` };
      return { good: tr`${done.text}.`, ...(item.kind === 'draft' ? { go: 'connections' } : {}) };
    }
    return { good: tr`"${button.label}" was submitted and is being handled. Refresh to see the result.` };
  },
};
