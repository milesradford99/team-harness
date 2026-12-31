// Registers a local project the service has just created for the requester (D-87). This is the only way to change
// long-term permissions without an admin (INV-04, INV-12), so it touches nothing but this one new name:
// names already registered, or shared with a connected repository, are never changed, and all the requester gets is
// this newly created empty project.
import type { GroupKey, Identity, ResourceRef } from '../contracts/index.ts';
import { ALL, BUSINESS, group, identityKey, type Rules, res, TOOLS, user } from './rules.ts';

export function claim(rules: Rules, g: GroupKey, by: Identity, ref: ResourceRef): boolean {
  const { rel } = rules;
  const self = res(ref);
  // Threads refer to repositories by their last segment: a duplicate name would confuse both people and the agent.
  const last = `/${ref.name}`.toLowerCase();
  const taken = rules.registered().some((r) => r.endsWith(last) && !r.startsWith(`${TOOLS}/`));
  if (taken || ref.system === TOOLS || rules.objects(ref)) return false;
  const from = { by: identityKey(by) };
  const sensitive = rules.sensitive(g);
  rel.transaction(() => {
    // Grants to a deleted project of the same name still exist; they must not apply to the new one.
    for (const e of rel.find({ object: self })) rel.remove(e, from.by);
    if (!rel.find({ subject: BUSINESS, object: ALL }).length) {
      rel.add({ subject: BUSINESS, relation: 'in', object: ALL }, { by: 'brain' });
    }
    rel.add({ subject: self, relation: 'in', object: sensitive ? ALL : BUSINESS }, from);
    if (sensitive) rel.add({ subject: group(g), relation: 'reader', object: self }, from);
    rel.add({ subject: user(from.by), relation: 'owner', object: self }, from);
  });
  return true;
}
