// What the session layer needs from policy (D-53, D-54, D-55): whether a group can use the bot, where a turn starts and
// ends, what to do when a card is clicked, and permission lookups.
// When write access is missing, policy opens an approval request for the permission. With "only this time", the
// permission is only valid in the turn started automatically after approval (INV-08).
import type { Card, CardFeedback, Identity, SpaceInfo } from './channel.ts';
import type { ActionCall, GroupKey, IdentityKey, ResourceRef } from './policy.ts';

/**
 * The state of an approval request: waiting for someone to decide, expired after 7 days without a decision; approved
 * and waiting for the automatically started turn to pick it up;
 * used once that turn has picked it up; rejected.
 */
export type TicketStatus = 'waiting' | 'approved' | 'used' | 'rejected' | 'expired';

/** A scheduled task that can hold long-term permissions (D-103): the id is fixed, the name is only for people. */
export interface JobRef {
  id: string;
  title: string;
}

export interface Ticket {
  /** The id of the request: 6 uppercase letters and digits, easy to type. */
  id: string;
  /** Why approval is needed. Only "missing permission" for now; future risk checks will use another kind (D-56). */
  kind: 'permission';
  sessionKey: string;
  turnId: number;
  commander: Identity;
  /** The resource to write to. */
  ref: ResourceRef;
  /** The request that caused it. */
  request: string;
  /**
   * The approval is for one operation with explicit parameters (D-79); without it, it is write access to the resource
   * for that turn.
   */
  action?: ActionCall;
  /** Requested during a run of this scheduled task (D-103): an admin may grant it to the task instead. */
  job?: JobRef;
  status: TicketStatus;
  /** ISO time. */
  createdAt: string;
  decidedBy?: Identity;
}

export interface TurnStart {
  turnId: number;
  sessionKey: string;
  group: GroupKey;
  commander: Identity;
  /** The turn started automatically after approval. Only it can pick up the temporary permission. */
  redo: boolean;
  /** Which bot does it, not set for the first (D-88): direct and sandboxed bots have different rules. */
  bot?: string | undefined;
  /** The scheduled task this is a run of: permissions granted to the task are valid in this turn (D-103). */
  job?: JobRef | undefined;
}

/**
 * How something that needs a person (missing permission, group not enabled) is put into words: the thread only says who
 * is being waited for, and those who can decide click in their private chat (D-61). All written by policy from facts.
 */
export interface TicketNotice {
  /** Shown on the card in the thread. */
  title: string;
  lines: string[];
  /** The card sent privately to those who can decide; it has the buttons. */
  card: Card;
  /** Those who can decide. */
  people: IdentityKey[];
}

/**
 * The result of clicking a button: feedback for the person who clicked, and, if it took effect, possibly a new turn to
 * redo the work or to continue with a question waiting in the group.
 */
export interface PressResult extends CardFeedback {
  /** The approval request decided by this click (approved or rejected). */
  ticket?: Ticket;
  /** The group enabled by this click; written `group#bot` when a bot other than the first was enabled (D-88). */
  opened?: string;
}

/**
 * Write access granted to a scheduled task (D-103). Only admins can grant it; the session layer withdraws it when the
 * instructions change or the task is deleted.
 */
export interface JobDesk {
  /**
   * The state of each item to write to: have means it can already be written; ask means an admin must approve;
   * unreadable means this chat cannot read it, so approving would not help.
   * soon: writable through the requester's own permission, which expires within 7 days.
   */
  needs(q: {
    job: string;
    group: GroupKey;
    by: Identity;
    bot: string | undefined;
    refs: ResourceRef[];
  }): { ref: ResourceRef; state: 'have' | 'ask' | 'unreadable'; soon?: true }[];
  /** Grants it to the task. If by is not an admin, nothing changes and this returns false (INV-12). */
  grant(job: JobRef, refs: ResourceRef[], by: Identity): boolean;
  /** Withdraws everything granted to it. Returns whether there was anything. */
  revoke(job: string): boolean;
  /** What to warn about when this bot runs with nobody present, written on the card that asks for confirmation. */
  caution(bot: string | undefined): string | undefined;
  /** The admins in a channel, and the names of those whose names are known. */
  admins(channel: string): { people: IdentityKey[]; names: string[] };
}

export interface AccessDesk {
  readonly jobs: JobDesk;
  /**
   * Whether this person can use the bot in this group now: not if the group is not enabled, has people from outside the
   * company, or cannot be looked up (INV-04). If it is not enabled and some admin can enable it, notice is given.
   * Sandboxed bots only depend on the group, and those other than the first must also be enabled there individually;
   * direct bots depend on the person, not on whether the group is enabled (D-63, D-88).
   */
  room(
    group: GroupKey,
    space: SpaceInfo | undefined,
    who: Identity,
    bot: string | undefined,
  ): { ok: true } | { ok: false; reason: string; notice?: TicketNotice };
  /**
   * Whether this person can chat privately now: they must be in at least one enabled group without people from outside
   * the company (INV-04, D-69). look checks one group and throws if it cannot.
   * Direct bots only look at the list of authorized people.
   */
  privateRoom(
    chat: GroupKey,
    who: Identity,
    look: (space: string) => Promise<SpaceInfo>,
    bot: string | undefined,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /**
   * Starts a turn: records its group and requester. With redo, picks up and returns the requests in this thread
   * approved for this person.
   */
  beginTurn(t: TurnStart): Ticket[];
  /** A turn ended (or was found interrupted after the service restarted): withdraws its temporary permissions. */
  endTurn(turnId: number): void;
  /**
   * Requests in this thread that were rejected and not yet reported to the agent. Reading them counts as reporting
   * them.
   */
  rejections(sessionKey: string): Ticket[];
  /**
   * What to call this group or private chat on approval cards: approvers read them in another window and need to know
   * where they come from.
   */
  placeOf(group: GroupKey): string;
  /** How a resource is called in threads: only the last segment, or the full name if another resource shares it. */
  nameOf(ref: ResourceRef): string;
  /** Someone clicked a card. Who may click and whether the request is still valid are decided here (INV-10, INV-12). */
  press(card: string, button: string, by: Identity): PressResult;
  /**
   * Permission questions in a thread: `/scope`, `/why <resource>`, "who can edit xx". Answered from the records without
   * a model; returns undefined if it is not such a question.
   */
  query(text: string, group: GroupKey, bot: string | undefined): string | Card | undefined;
  /**
   * Resources registered individually that this bot can read in this group (those registered as part of a group cannot
   * be listed).
   */
  readable(group: GroupKey, bot: string | undefined): ResourceRef[];
  /** Whether this bot can read this resource in this group now. Never for unregistered ones. */
  canRead(group: GroupKey, ref: ResourceRef, bot: string | undefined): boolean;
  /**
   * Registers a local project the service just created for the requester (D-87), who becomes its owner. Created in an
   * ordinary group or a private chat it is a business resource; created in a group that can read sensitive resources,
   * only that group can read it.
   * Returns false and changes nothing if the name was registered before or is shared with a connected repository
   * (INV-04, INV-12).
   */
  claim(group: GroupKey, by: Identity, ref: ResourceRef): boolean;
  /**
   * This group can read sensitive resources. Such groups record no new notes and cannot read websites outside the
   * allowed list.
   */
  sensitive(group: GroupKey): boolean;
  /**
   * This group can read sensitive resources or use tools limited to certain groups: results of its scheduled tasks
   * cannot be moved out, and it cannot be the team group (INV-04, D-101).
   */
  exclusive(group: GroupKey): boolean;
  /**
   * Whether a bot other than the first can come along to this group when a scheduled task is moved: only if the group
   * is enabled; otherwise returns false and changes nothing.
   * by is the admin who clicked move in the admin console; the bot is only really enabled when it is given (D-88,
   * INV-12).
   */
  host(group: GroupKey, bot: string, by?: string): boolean;
}
