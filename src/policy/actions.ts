// Operations with explicit parameters (D-79): "Approve once" is valid once for exactly these parameters and is
// withdrawn as soon as it is used, without waiting for the turn to end (INV-08).
// People with long-term write access do not go through here.
import type { AccessRequest, ActionCall, Grounds, ResourceRef, Ticket } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Provenance, Relations } from './relations.ts';
import { resourceText, turn } from './rules.ts';

/** The card must list the parameters verbatim; anything longer cannot be checked by a person. */
const MAX_SHOWN = 8000;
/** How many operations may wait for approval in one session at a time; more than this is just noise. */
export const MAX_WAITING = 5;

/**
 * The approval is attached to this object, separate from write access to the resource itself: neither other operations
 * nor the same operation with other parameters can use it.
 */
const object = (ref: ResourceRef, a: ActionCall) => `act:${resourceText(ref)}#${a.digest}`;

export const tooLong = (a: ActionCall) => a.params.reduce((n, p) => n + p.name.length + p.value.length, 0) > MAX_SHOWN;

/** The turn started automatically after approval picks up this one operation. */
export function allowOnce(rel: Relations, turnId: number, t: Ticket & { action: ActionCall }, p: Provenance) {
  rel.add({ subject: turn(turnId), relation: 'writer', object: object(t.ref, t.action) }, p);
}

/** Uses up the permission granted to this operation in this turn; returns undefined if there is none. */
export function useOnce(rel: Relations, req: AccessRequest, ref: ResourceRef, a: ActionCall): Grounds | undefined {
  const e = rel.find({ subject: turn(req.turnId), relation: 'writer', object: object(ref, a) })[0];
  if (!e || !rel.remove(e, 'brain')) return undefined;
  return { by: e.by, ...(e.ticket ? { ticket: e.ticket } : {}) };
}

/** One line per parameter; multi-line values are kept as they are. */
export const paramLines = (a: ActionCall) =>
  a.params.length ? a.params.map((p) => tr`${p.name}: ${p.value}`) : [tr`No parameters`];
