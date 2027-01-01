// Every change to long-term permissions is sent privately to all admins and can be undone with one click (D-57, D-60).
// If an admin's account is stolen or someone changes things on the machine, at least somebody finds out at once.
// Changes come from relation_log, both those made on cards and those made on the machine. Permissions valid for a
// single turn do not count; their approval request already asked someone.
import type { DatabaseSync } from 'node:sqlite';
import type { Card, GroupKey, Identity, IdentityKey, PressResult } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Explain } from './explain.ts';
import { type LoggedChange, Relations } from './relations.ts';
import { ALL, BUSINESS, DIRECT, identityKey, Names, placeKey, Rules } from './rules.ts';
import { Tickets } from './tickets.ts';

export interface ChangeNotice {
  card: Card;
  people: IdentityKey[];
}

/** The most changes written on one card. */
const MAX_LINES = 15;
const PREFIX = 'change:';

/**
 * Withdrawn from a task by the service because it was deleted or its instructions changed (D-103): nobody made this
 * change, so no notice.
 */
const cleanup = (c: LoggedChange) => c.change === 'remove' && c.by === 'brain' && c.subject.startsWith('job:');
const longTerm = (c: LoggedChange) =>
  !cleanup(c) &&
  c.relation !== 'in' &&
  c.subject !== BUSINESS &&
  !c.subject.startsWith('turn:') &&
  !c.object.startsWith('turn:');
/** Admin status can only be changed on the machine. */
const undoable = (c: LoggedChange) => c.change === 'add' && c.object !== ALL;

export class AccessChanges {
  readonly #rel: Relations;
  readonly #rules: Rules;
  readonly #names: Names;
  readonly #explain: Explain;
  readonly #tickets: Tickets;

  constructor(db: DatabaseSync) {
    this.#rel = new Relations(db);
    this.#rules = new Rules(this.#rel);
    this.#names = new Names(db);
    this.#explain = new Explain(this.#rules, this.#names);
    this.#tickets = new Tickets(db, this.#rel.now);
  }

  last = (): number => this.#rel.lastChange();

  /**
   * Among changes numbered above after: newly enabled groups (bots other than the first are written `group#app`), and
   * people newly allowed to use direct mode.
   */
  opened = (after: number): (GroupKey | IdentityKey)[] =>
    this.#rel
      .changes(after)
      .filter((c) => c.change === 'add')
      .filter(
        (c) =>
          c.relation === 'uses' ||
          (c.relation === 'reader' ? c.object === BUSINESS : c.object === DIRECT || c.object === ALL),
      )
      .filter((c) => c.relation !== 'in')
      .map((c) => {
        const who = c.subject.replace(/^(group|user):/, '');
        return c.relation === 'uses' ? placeKey(who, c.object.slice('bot:'.length)) : who;
      });

  /** Requests still waiting for approval whose requester already has a long-term permission (D-112). */
  met = (): string[] =>
    this.#tickets
      .waiting()
      .filter((t) => this.#rules.lasting(identityKey(t.commander), t.job?.id, t.ref))
      .map((t) => t.id);

  /** Changes numbered above after; consecutive changes by the same person share one card. */
  notices(after: number): ChangeNotice[] {
    const groups: LoggedChange[][] = [];
    for (const c of this.#rel.changes(after).filter(longTerm)) {
      const last = groups.at(-1);
      if (last && last.length < MAX_LINES && last[0]?.by === c.by) last.push(c);
      else groups.push([c]);
    }
    return groups.map((g) => this.#notice(g));
  }

  #notice(g: LoggedChange[]): ChangeNotice {
    const who = this.#names.of((g[0] as LoggedChange).by);
    const lines = g.map((c) => this.#line(c));
    const undo = g.some(undoable);
    // Admins who were just removed must know too: whoever stole an account may start by removing the other admins.
    const gone = g.filter((c) => c.object === ALL && c.change === 'remove').map((c) => c.subject.slice('user:'.length));
    return {
      people: [...new Set([...this.#rules.admins(), ...gone])],
      card: {
        id: `${PREFIX}${g[0]?.id}-${g.at(-1)?.id}`,
        tone: 'info',
        title: tr`${who} changed long-term permissions`,
        lines,
        panels: [],
        buttons: undo
          ? [
              {
                label: tr`Undo`,
                value: 'undo',
                style: 'danger',
                confirm: tr`Revokes every permission granted in this change, effective immediately.`,
              },
            ]
          : [],
        note: tr`All admins are notified when long-term permissions change. The admin role can only be changed in the admin console.`,
      },
    };
  }

  #line(c: LoggedChange): string {
    const [who, what] = [this.#explain.object(c.subject), this.#explain.object(c.object)];
    const said =
      c.object === ALL
        ? tr`${who} is an admin`
        : c.object === DIRECT
          ? tr`${who} can use bots in direct mode`
          : {
              reader: tr`${who} can read ${what}`,
              writer: tr`${who} can write to ${what}`,
              owner: tr`${who} is an owner of ${what}`,
              member: tr`${who} belongs to ${what}`,
              uses: tr`${who} can use ${what}`,
            }[c.relation as 'reader' | 'writer' | 'owner' | 'member' | 'uses'];
    const until = c.expiresAt ? tr`, valid until ${new Date(c.expiresAt).toLocaleDateString('sv-SE')}` : '';
    return tr`${c.change === 'add' ? tr`Added` : tr`Removed`}: ${said}${until}${c.ticket ? tr` (approval request ${c.ticket})` : ''}`;
  }

  /**
   * Withdraws the permissions added on this card, except those changed again since. Returns undefined if it is not this
   * kind of card.
   */
  press(card: string, button: string, by: Identity): PressResult | undefined {
    const m = /^change:(\d+)-(\d+)$/.exec(card);
    if (!m) return undefined;
    if (button !== 'undo') return { ok: false, text: tr`This action does not exist` };
    if (!this.#rules.isAdmin(identityKey(by)))
      return { ok: false, text: tr`Not applied: only admins can change long-term permissions` };
    const [from, to] = [Number(m[1]), Number(m[2])];
    const mine = this.#rel.changes(from - 1).filter((c) => c.id <= to && longTerm(c));
    const still = mine.filter(undoable).filter((c) => this.#rel.find(c).some((e) => e.at === c.at));
    if (!still.length) return { ok: false, text: tr`These permissions were already removed or changed again` };
    for (const c of still) this.#rel.remove(c, identityKey(by));
    const { card: was } = this.#notice(mine);
    const done = still.map((c) => this.#line(c).replace(tr`Added: `, tr`Revoked: `));
    return {
      ok: true,
      text: tr`Undone`,
      card: { ...was, tone: 'done', title: tr`Change undone by ${by.name}`, lines: done, buttons: [] },
    };
  }
}
