// Cards that stay in the thread and are no longer updated (D-61, D-70): when continuing on a new one, and when a
// running one got an addition and stopped halfway. All pure functions.
import type { Card } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { DONE } from './headline.ts';
import { isHowTo } from './questions.ts';
import { type ReplyView, render } from './reply-view.ts';
import { leaveDone } from './step-view.ts';

/**
 * One that stays. said: what it said, for agents that read the chat history later; halfway: it stopped in the middle,
 * and if updating it fails nothing else is sent.
 */
export interface PastCard {
  card: Card;
  said: string;
  halfway?: true;
}

/** What this card said, for agents that read the chat history later. An empty string if there is no result yet. */
export function wordsOf({ title, answer, tone }: Card): string {
  if (tone === 'working' || tone === 'info') return answer ?? '';
  return [title === DONE || (tone === 'done' && answer) ? '' : title, answer].filter(Boolean).join('\n');
}

/** It stopped and now continues: the old card loses its buttons, which move to the new one. */
export function asPast(c: Card): PastCard {
  const { form, ...rest } = c;
  // What was asked stays readable next to what was chosen.
  const lines = [...c.lines.filter((l) => !isHowTo(l)), ...(form?.fields ?? []).map((f) => f.label)];
  const card: Card = { ...rest, lines, buttons: [], panels: c.panels.map(({ buttons: _, ...p }) => p) };
  return { card, said: wordsOf(card) };
}

/**
 * An addition came while it was running: the old card stays as it is at this moment, and what is on it is not repeated
 * on the new card below the addition (D-70).
 * Who is being waited for and whether the addition was read is on the new one.
 */
export function splitOff(id: number, v: ReplyView, chat: boolean): PastCard {
  const card: Card = {
    ...render(id, { ...v, waits: [], unread: false, background: [] }, chat),
    ...{ frozen: true, tone: 'info', title: tr`Addition received; see the new card below for progress`, buttons: [] },
  };
  const said = v.answer.slice(v.told?.answer ?? 0).trim();
  Object.assign(v, { earlier: leaveDone(v.earlier), steps: leaveDone(v.steps), writing: '' });
  v.told = { facts: v.facts.length, answer: v.answer.length };
  return { card, said, halfway: true };
}

/** If the card cannot be sent at all, falls back to an ordinary message. */
export const asText = (c: Card): string => [c.title, ...(c.answer ? [c.answer] : []), ...c.lines].join('\n\n');
