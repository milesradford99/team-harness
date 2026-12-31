// What can be done right in a row of a list: disabling, enabling, verifying and removing a system or tool, and changing
// the level of a repository. The consequences are in the menu, in the same words as on their own pages.

import { tr } from '../../../lang/index.ts';
import { type Html, html, type Part } from '../html.ts';
import { confirm, item, menu, press } from '../ui.ts';
import { levelTag } from './projects.ts';

const CELL = 'cell fit';
export const STOP_NOTE = tr`It can no longer be used as soon as it is disabled. Its configuration and access are kept, and it can be enabled again at any time.`;
export const DROP_NOTE = tr`Removing it cannot be undone. The access of groups to it is deleted, and the records of its calls are kept. If the tool is still in the Harness repository, you will be asked to confirm it again.`;

export interface Switch {
  name: string;
  off: boolean;
  /** Whether it can really connect once. */
  check: boolean;
}

/**
 * The state cell: opens a menu to disable, enable and verify. The actions of systems and tools have different names.
 */
export function statusMenu(kind: 'tool' | 'system', { name, off, check }: Switch, now: Part): Html {
  const act = kind === 'tool' ? 'tool-turn' : 'system';
  const to: Record<string, string> = kind === 'tool' ? (off ? {} : { off: '1' }) : off ? { on: '1' } : {};
  const items = html`${check && item(`${kind}-check`, tr`Verify connection`, tr`Really connects once with the present credential.`, { name }, tr`Verifying`)}
${off ? item(act, tr`Resume`, tr`Effective immediately, with the same configuration and access as before.`, { name, ...to }) : item(act, tr`Disable`, STOP_NOTE, { name, ...to })}`;
  return menu(`state-${kind}-${name}`, tr`State of ${name}`, now, items, CELL);
}

export const dropMenu = (name: string): Html =>
  menu(
    `drop-${name}`,
    tr`Remove ${name}`,
    tr`Remove`,
    confirm(DROP_NOTE, press('tool-drop', tr`Remove`, { kind: 'no mini', with: { name } })),
    'btn quiet mini',
  );

/**
 * Changes to another level: the text of the button, the consequences and the action. groups: which groups can use
 * business repositories.
 */
export function levelSwap(r: { id: string; sensitive: boolean }, noun: string, groups: string) {
  const label = tr`Make this a ${r.sensitive ? tr`business` : tr`sensitive`} ${noun}`;
  const note = r.sensitive
    ? tr`After this, ${groups} can read this ${noun}.`
    : tr`After this, only the groups named can read it; other groups lose read access at once.`;
  const to: Record<string, string> = r.sensitive ? {} : { sensitive: '1' };
  return { label, note, action: press('level', label, { kind: 'no mini', with: { id: r.id, ...to } }) };
}

export function levelMenu(r: { id: string; sensitive: boolean }, groups: string): Html {
  const { note, action } = levelSwap(r, tr`repository`, groups);
  return menu(`level-${r.id}`, tr`Level of ${r.id}`, levelTag(r.sensitive), confirm(note, action), CELL);
}
