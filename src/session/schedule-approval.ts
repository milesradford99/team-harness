// Write access granted to a scheduled task (D-103): requested from the admins in a private message, approved or
// rejected by an admin on the card or in the admin console. Who may approve was checked by the caller.
import type { Card, CardFeedback, Identity, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { askCard, jobCard, refText } from './schedule-cards.ts';
import { jobOf, type Schedule, type Spec } from './schedule-store.ts';
import type { SchedulesOptions } from './schedules.ts';

type Desk = Pick<SchedulesOptions, 'store' | 'desk' | 'cards' | 'runs' | 'follow'>;

/**
 * Asks the admins in a private message. If nobody got it the task is paused; it must not wait forever for a request
 * nobody knows about.
 */
export function askWrites({ cards, desk, runs, follow }: Desk, s: Schedule, refs: ResourceRef[], soon: boolean) {
  const { people } = desk.jobs.admins(s.owner.channel);
  const send = async () => {
    if (await cards.send(askCard(s, s.spec as Spec, refs, soon), people)) return;
    if (!soon)
      runs.pause(
        s,
        tr`This needs an admin to approve write access, but no admin received the request. Contact whoever deployed the service.`,
      );
  };
  follow(send());
}

interface Decided {
  result: CardFeedback;
  /** Approved: carries the state from before the approval; one that was waiting for approval is now enabled. */
  granted?: Schedule;
}

/** What is approved is exactly what the card lists. */
export function decideWrites(o: Desk, s: Schedule, version: number, button: string, by: Identity): Decided {
  const { store, desk, cards, runs, follow } = o;
  const no = (text: string): Decided => ({ result: { ok: false, text } });
  const { spec, asked } = s;
  if (spec?.version !== version || !asked?.length) return no(tr`This request is no longer valid`);
  const done = (title: string, lines: string[], tone: Card['tone']): CardFeedback => {
    const card: Card = { id: jobCard(s.id, version), tone, title, lines, panels: [], buttons: [] };
    follow(cards.replace(card));
    return { ok: true, text: title, card };
  };
  const all = asked.map(refText).join(tr`, `);
  const what = tr`The scheduled task "${spec.title}" writes to ${all}`;
  if (button === 'reject') {
    store.set(s.id, { asked: undefined, declinedAt: Date.now() });
    if (s.state === 'asking') {
      runs.pause(
        s,
        tr`${by.name} did not approve writing to ${all}. Change the task so it does not write there, or talk to them and then resume it.`,
      );
      // An admin just rejected it, so they are not asked to resume it.
      store.set(s.id, { byAdmin: true });
    }
    return { result: done(tr`Rejected`, [what, tr`Handled by: ${by.name}`], 'info') };
  }
  if (button !== 'yes') return no(tr`This action does not exist`);
  if (!desk.jobs.grant(jobOf(s, spec), asked, by)) return no(tr`Not applied: only admins can approve this`);
  const granted = store.set(s.id, { asked: undefined });
  const lines = [what, tr`Handled by: ${by.name}. It can be withdrawn under "Scheduled tasks" in the admin console.`];
  return { result: done(tr`Approved`, lines, 'done'), granted };
}
