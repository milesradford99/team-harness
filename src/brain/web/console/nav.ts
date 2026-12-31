// The sections of the admin console (D-64): which groups are on the left and which pages are in each is only set here.
// The names should tell someone who opens it for the first time what is inside.
// Every page belongs to exactly one place, which scripts/governance/nav.ts checks.

import { tr } from '../../../lang/index.ts';
import type { IconName } from '../icons.ts';

export interface Item {
  path: string;
  name: string;
  icon: IconName;
  /** Pages opened from within this one have a link back at the top left. */
  inside?: string[];
}

export interface Group {
  /** The overview is a group of its own without a name. */
  name: string;
  items: Item[];
}

export const GROUPS: Group[] = [
  { name: '', items: [{ path: '', name: tr`Overview`, icon: 'overview', inside: ['tour'] }] },
  {
    name: tr`Activity`,
    items: [
      { path: 'sessions', name: tr`Task records`, icon: 'tasks' },
      { path: 'schedules', name: tr`Scheduled tasks`, icon: 'clock' },
      { path: 'background', name: tr`Background tasks`, icon: 'server' },
      { path: 'approvals', name: tr`Approvals`, icon: 'approvals' },
      { path: 'usage', name: tr`Usage`, icon: 'usage' },
    ],
  },
  {
    name: tr`Members and access`,
    items: [
      { path: 'people', name: tr`Members`, icon: 'people', inside: ['why'] },
      { path: 'groups', name: tr`Groups`, icon: 'groups' },
      { path: 'repos', name: tr`Repositories`, icon: 'repos', inside: ['guide/code'] },
      { path: 'changes', name: tr`Access changes`, icon: 'history' },
    ],
  },
  {
    name: tr`Bots and tools`,
    items: [
      { path: 'bots', name: tr`Bots`, icon: 'bot', inside: ['guide/model', 'guide/line', 'guide/feishu'] },
      { path: 'accounts', name: tr`Model accounts`, icon: 'account' },
      { path: 'connections', name: tr`External tools`, icon: 'plug' },
      { path: 'keys', name: tr`Credentials`, icon: 'key' },
      { path: 'prompts', name: tr`Prompts`, icon: 'book' },
    ],
  },
  {
    name: tr`Internal network`,
    items: [
      { path: 'computers', name: tr`Members' computers`, icon: 'computer' },
      { path: 'task-page', name: tr`Member task page`, icon: 'inbox' },
    ],
  },
  {
    name: tr`System`,
    items: [
      { path: 'status', name: tr`Service status`, icon: 'status' },
      { path: 'version', name: tr`Updates`, icon: 'version' },
      {
        path: 'system',
        name: tr`General settings`,
        icon: 'settings',
        inside: ['guide/harness', 'guide/machine', 'guide/start'],
      },
    ],
  },
];

export const itemOf = (at: string): Item | undefined =>
  GROUPS.flatMap((g) => g.items).find((i) => i.path === at || i.inside?.includes(at));
