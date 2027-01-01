// Which kind a task belongs to and how it is written (D-96): only from facts on record, without guessing what the
// agent's words mean. All pure functions.
import type { Card, CardButton, ChangeState, InboxDetail, InboxItem, InboxKind } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { firstLine } from './headline.ts';
import { choosing, type ReplyView } from './reply-view.ts';

/**
 * What can be clicked on the web page is only the task's own buttons; approvals and changes to notes stay in the chat.
 */
const OWN = /^(stop|unwait|unfollow|refollow|retry|talk:(?:new|keep)|pick:\d+:\d+|submit)$/;
/**
 * On the web page an approval request can only be approved this once or rejected; lasting access is only given on the
 * card in the chat (INV-20).
 */
const TICKET = /^[A-Z0-9]{6}$/;
const ONCE = new Set(['once', 'reject']);
/** How lines of the cards begin (cards.ts in policy, origin.ts). */
const OPERATION = tr`Operation: `;
const FROM = tr`From: `;
const MAX_TITLE = 60;
const MAX_LINE = 200;

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** A task without a name uses the first line of the original words. */
export const titleOf = (prompt: string) =>
  clip(prompt.trim().split('\n', 1)[0]?.trim() ?? '', MAX_TITLE) || tr`(attachments only)`;

/**
 * change: how the pull request in the result is doing; missing if this task did not open it or it cannot be looked up.
 */
export function kindOf(v: ReplyView, change: ChangeState['state'] | undefined): InboxKind {
  if (v.phase === 'queued') return 'queued';
  if (v.phase === 'working') return 'working';
  if (v.phase === 'held') return choosing(v) ? 'answer' : 'colleague';
  if (v.phase === 'refused' || v.ending.how === 'stopped') return 'done';
  // One that was seen but is still waiting for an approval or checks keeps saying what it is waiting for.
  if (v.asking) return v.seen ? 'done' : 'answer';
  if (v.ending.how === 'failed') return v.seen ? 'done' : 'failed';
  if (v.waits.length) return 'colleague';
  if (v.watching?.length) return 'watching';
  if (v.seen) return 'done';
  if (v.paused || v.lapsed || v.denied) return 'failed';
  if (change === 'open') return 'review';
  return change ? 'done' : 'result';
}

/** Results of a scheduled task that need no attention any more once it has run again. */
export const OVERTAKEN = new Set<InboxKind>(['result', 'failed', 'review']);

const CHECKS = {
  none: '',
  running: tr`checks are running`,
  passed: tr`checks passed`,
  failed: tr`checks failed`,
  unstarted: tr`checks did not start`,
};
const STATE = { open: tr`Waiting for review`, merged: tr`PR merged`, closed: tr`PR closed` };

/** The sentence in the list. card is how the card in the thread looks now. */
export function lineOf(v: ReplyView, card: Card, change: ChangeState | undefined): string {
  if (change)
    return [STATE[change.state], change.state === 'open' && CHECKS[change.checks]].filter(Boolean).join(tr`; `);
  const said = v.answer.trim();
  if (v.phase === 'ended' && card.tone === 'done') return clip(firstLine(said) ?? said, MAX_LINE) || tr`Done`;
  return clip(card.title, MAX_LINE);
}

export const ownButtons = (card: Card): CardButton[] => card.buttons.filter((b) => OWN.test(b.value));

/**
 * A card they need to decide on. If it is not an approval request (enabling a group, confirming the use of a computer)
 * it changes something lasting, so it only says where to handle it.
 */
export function cardItem(card: Card, at: number): Omit<InboxItem, 'link'> {
  const buttons = TICKET.test(card.id) ? card.buttons.filter((b) => ONCE.has(b.value)) : [];
  const [place = ''] = card.lines;
  const found = card.lines.find((l) => l.startsWith(OPERATION))?.slice(OPERATION.length);
  const line = found ?? card.lines[1] ?? '';
  return {
    ...{ id: `card:${card.id}`, kind: 'approve', title: card.title, at, basis: at, buttons },
    place: place.startsWith(FROM) ? place.slice(FROM.length) : place,
    line: buttons.length ? clip(line, MAX_LINE) : tr`Handle this on the card in the chat.`,
  };
}

export const cardDetail = (item: InboxItem, card: Card): InboxDetail => ({
  ...item,
  ...{ words: [], answer: card.answer ?? '', open: false },
  lines: item.buttons.length ? card.lines : [...card.lines, item.line],
  panels: card.panels.filter((p) => !p.buttons?.length),
});
