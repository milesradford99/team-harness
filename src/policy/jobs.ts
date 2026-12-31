// Write access granted to a scheduled task (D-103): only admins can grant it, it only works in the task's own runs, and
// it is withdrawn when the task is gone or its instructions change.
import type { JobDesk, JobRef } from '../contracts/index.ts';
import { identityKey, job, type Names, type Rules, res, turn, user } from './rules.ts';

/**
 * When the requester's own permission has this long left, admins are asked in advance to grant it to the task instead,
 * so that it does not suddenly stop working that day.
 */
const SOON_MS = 7 * 24 * 3600_000;

export class Jobs implements JobDesk {
  readonly #rules: Rules;
  readonly #names: Names;

  constructor(rules: Rules, names: Names) {
    this.#rules = rules;
    this.#names = names;
  }

  needs: JobDesk['needs'] = ({ job: id, group, by, refs }) =>
    refs.map((ref) => {
      const objects = this.#rules.objects(ref);
      if (!objects || !this.#rules.groupCanRead(group, ref)) return { ref, state: 'unreadable' };
      const { rel } = this.#rules;
      if (rel.has(job(id), ['writer'], objects)) return { ref, state: 'have' };
      const own = rel.because(user(identityKey(by)), ['writer', 'owner'], objects);
      if (!own) return { ref, state: 'ask' };
      const soon = own.expiresAt !== undefined && own.expiresAt - rel.now() < SOON_MS;
      return { ref, state: 'have', ...(soon ? { soon: true as const } : {}) };
    });

  grant: JobDesk['grant'] = ({ id, title }, refs, by) => {
    const who = identityKey(by);
    if (!this.#rules.isAdmin(who)) return false;
    this.#names.remember(job(id), title);
    for (const ref of refs) {
      this.#rules.rel.add({ subject: job(id), relation: 'writer', object: res(ref) }, { by: who });
    }
    return true;
  };

  revoke: JobDesk['revoke'] = (id) => {
    const mine = this.#rules.rel.find({ subject: job(id), relation: 'writer' });
    for (const e of mine) this.#rules.rel.remove(e, 'brain');
    return mine.length > 0;
  };

  caution = () => undefined;

  admins: JobDesk['admins'] = (channel) => {
    const people = this.#rules.admins().filter((a) => a.startsWith(`${channel}:`));
    return { people, names: people.flatMap((p) => this.#names.known(p) ?? []) };
  };

  /** Which scheduled task this turn is a run of, written on the approval request. */
  of(turnId: number): { job?: JobRef } {
    const lender = this.#rules.rel.find({ relation: 'lends', object: turn(turnId) })[0]?.subject;
    return lender ? { job: { id: lender.slice('job:'.length), title: this.#names.of(lender) } } : {};
  }
}
