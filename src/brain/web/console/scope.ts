// Who can write and which groups can read without separate access, as shown in the tables of repositories and systems.

import { tr } from '../../../lang/index.ts';
import { hasSandboxed, type Web } from '../context.ts';

/**
 * anyone: everyone who can use the bots can write, nothing is granted separately. With only bots in direct mode there
 * are no approvals and groups need not be enabled.
 */
export const openTo = (w: Web) =>
  hasSandboxed(w)
    ? { anyone: false, writers: tr`only admins`, groups: tr`every enabled group` }
    : { anyone: true, writers: tr`all authorized members`, groups: tr`all groups` };
