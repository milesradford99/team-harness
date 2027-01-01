// How the card says what a task is waiting for (D-70) and which pull requests it follows (D-110). All pure functions.
import type { Card } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { ReplyView } from './reply-view.ts';

/** The part of the card that depends on the state. */
export type Head = Pick<Card, 'tone' | 'title' | 'lines' | 'buttons' | 'form' | 'box' | 'asides'> & {
  panels?: Card['panels'];
};

/** Waiting for checks, a review or a time. A single one goes in the title, several are listed. */
export function watchingHead(all: NonNullable<ReplyView['watching']>): Head {
  const titles = all.map((w) => w.title);
  const [first, ...more] = titles;
  return {
    tone: 'waiting',
    title: more.length ? tr`Waiting (${titles.length} items)` : tr`Waiting: ${first}`,
    lines: more.length ? titles : [],
    buttons: [{ label: all.some((w) => w.job) ? tr`Stop and cancel` : tr`Cancel waiting`, value: 'unwait' }],
  };
}

/**
 * Which pull requests it follows and which background services are running, after the result. After someone stopped a
 * turn it does not continue by itself.
 */
export function withFollowing(v: Pick<ReplyView, 'following' | 'serving' | 'rested' | 'ending'>, head: Head): Head {
  const names = (v.following ?? []).map((f) => f.title).join(tr`, `);
  const serving = v.serving ?? [];
  const line =
    v.ending.how === 'stopped'
      ? tr`Following ${names} is paused. It resumes when the task continues in this thread.`
      : tr`Following ${names}. New review comments, failed checks and conflicts are handled automatically.`;
  return {
    ...head,
    asides: [...(head.asides ?? []), ...(names ? [line] : []), ...serving.map((s) => tr`Running: ${s.title}.`)],
    buttons: [
      ...head.buttons,
      ...(names ? [{ label: tr`Stop following`, value: 'unfollow', style: 'quiet' as const }] : []),
      ...(serving.length ? [{ label: tr`Stop the service`, value: 'unserve', style: 'quiet' as const }] : []),
      ...(v.rested?.length ? [{ label: tr`Follow again`, value: 'refollow', style: 'quiet' as const }] : []),
    ],
  };
}

/**
 * Continuing on another card: what it waits for, follows and keeps running moves to the new card, and the old one keeps
 * only the result.
 */
export function passOn({ following, serving, rested: _, ...past }: ReplyView): {
  past: ReplyView;
  kept: Partial<ReplyView>;
} {
  const { waits, watching, seen, again } = past;
  const kept = {
    waits,
    ...(watching ? { watching } : {}),
    ...(following ? { following } : {}),
    ...(serving ? { serving } : {}),
    ...(seen || again ? { again: true as const } : {}),
  };
  return { past, kept };
}
