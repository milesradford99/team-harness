// The confirmation card of a scheduled task (D-101): closing a draft, and replacing the card once it was handled.
import type { Card, ChannelAdapter } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { planCard, planDone, refText } from './schedule-cards.ts';
import type { Schedule, ScheduleStore, Spec } from './schedule-store.ts';

interface CardOptions {
  store: ScheduleStore;
  channel: ChannelAdapter;
  follow: (p: Promise<unknown>) => void;
  log: (msg: string) => void;
}

/** Removes the draft and replaces its card with a sentence. */
export function closeDraft(o: CardOptions, s: Schedule, why: string): Card | undefined {
  if (!s.draft) return undefined;
  const card = planDone(
    planCard(s.id, s.draft.version),
    tr`The scheduled task "${s.draft.title}"`,
    [tr`${why}.`],
    'info',
  );
  o.store.set(s.id, { draft: undefined, card: undefined });
  replaceCard(o, s, card);
  return card;
}

export function replaceCard({ channel, follow, log }: CardOptions, { card: at }: Schedule, card: Card) {
  if (!at) return;
  const failed = (e: Error) => log(tr`Cannot update the scheduled task's card ${card.id}: ${e.message}`);
  follow(channel.show(at.thread, card, at.ref).catch(failed));
}

/** Whether two versions do the same work, so that access granted to one also fits the other (D-103). */
export const sameWork = (a: Spec, b: Pick<Spec, 'what' | 'writes' | 'computer'>) =>
  a.what === b.what &&
  a.computer?.id === b.computer?.id &&
  a.writes.map(refText).sort().join() === b.writes.map(refText).sort().join();
