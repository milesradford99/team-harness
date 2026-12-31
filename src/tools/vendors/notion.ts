// Notion: connects to the official MCP service, by signing in or by pasting the workspace's MCP token (D-97).
// The action names follow the official documentation, https://developers.notion.com/guides/mcp/mcp-supported-tools ;
// descriptions and parameters come from the service.

import { tr } from '../../lang/index.ts';
import type { Action } from '../manifest.ts';
import { builtin } from './builtin.ts';

const all = (access: Action['access'], names: string[]) =>
  Object.fromEntries(names.map((n) => [`notion-${n}`, { access, description: '', input: {} }]));

/**
 * What is not listed is not open: deleting and restoring, personal memory, calendars, skills and agents, and
 * connector-search and ai-search, which also search Slack and cloud drives.
 */
const read = [
  ...['search', 'fetch', 'list-pages', 'list-page-backlinks', 'query-data-sources', 'get-comments'],
  ...['view-version', 'get-version-changes', 'get-teams', 'get-users', 'get-self', 'get-async-task'],
];
const write = [
  ...['create-pages', 'update-page', 'move-pages', 'duplicate-page', 'create-comment'],
  ...['create-database', 'update-data-source', 'create-view', 'update-view'],
];

/** The result of notion-get-self: { workspace: { name }, user: { name, email } }, where names may be empty. */
function who(text: string): string | undefined {
  const { workspace, user } = JSON.parse(text) as Record<'workspace' | 'user', Record<string, string> | undefined>;
  const person = [user?.name, user?.email && tr`(${user.email})`].filter(Boolean).join('') || user?.id;
  const space = workspace?.name || workspace?.id;
  return person && space ? tr`${person}, workspace ${space}` : undefined;
}

export const notion = builtin({
  category: 'chat',
  vendor: 'Notion',
  about: tr`Searches and reads pages, databases and comments; creating and changing need approval.`,
  start: { name: 'notion', description: tr`Notion: documents, databases and comments` },
  site: 'https://app.notion.com/developers/connections',
  prepare: [
    tr`Needs a Business or Enterprise plan and has to be done by a workspace owner.`,
    tr`Choose New MCP token to create a token; it can be named Team Harness.`,
    tr`Choose the tools that may be used. For searching choose \`notion-search\`, not \`notion-ai-search\`, which also searches Slack and other systems.`,
    tr`Copy the token and enter it below.`,
  ],
  caution: tr`The pages this connection can read are open to all enabled groups, and groups cannot be told apart by page.`,
  login: {
    about: {
      login: tr`Sign in on Notion's page; works with every plan`,
      token: tr`The token belongs to the workspace and needs no sign-in in the browser; Business and Enterprise plans only`,
    },
    prepare: [
      tr`Prepare a Notion account just for the team, not a personal one. Guest accounts cannot sign in.`,
      tr`Share only the pages needed with this account.`,
      tr`Do not connect Slack, cloud drives or other systems to this account, or their content may be read too.`,
    ],
    caution: tr`A Notion sign-in lasts at most 180 days; admins are reminded before it expires.`,
  },
  mcp: { url: 'https://mcp.notion.com/mcp' },
  signIn: { days: 180, who: { action: 'notion-get-self', read: who } },
  fields: [{ where: 'keys', name: 'TOKEN', label: tr`MCP token` }],
  connect: { MCP: 'mcp.notion.com:443' },
  actions: { ...all('read', read), ...all('write', write) },
});
