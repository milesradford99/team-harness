// The preset for Feishu docs (D-79): the agent uses the official lark-cli directly in the sandbox, and the gateway adds
// the app's token.
// The list follows the requests actually sent by lark-cli 1.0.101 (`--dry-run`), without messages, contacts, calendars,
// permission management and deletion.
// Addresses only contain the id of the document itself and do not show which wiki it belongs to, so there are three
// resources by kind; which documents can be seen depends on what was authorized in Feishu.

import { tr } from '../lang/index.ts';
import { parseSystem, type Route, type SystemConfig } from './systems.ts';
import type { Template } from './templates.ts';

/** One row: resource, path, allowed parameters, methods (GET if not given), read or write (by method if not given). */
type Row = [resource: string, path: string, query?: string, method?: string, access?: 'read'];

const PAGE = 'page_size page_token';
const TABLE = '/base/v3/bases/:base/tables/:table';

const ROWS: Row[] = [
  // Documents: docs, drive +search, drive +inspect, comments, wiki
  ['docs', '/search/v2/doc_wiki/search', '', 'POST', 'read'],
  ['docs', '/docs_ai/v1/documents/:doc/fetch', '', 'POST', 'read'],
  ['docs', '/docs_ai/v1/documents/:doc/histories', PAGE],
  ['docs', '/docs_ai/v1/async_tasks/:task'],
  ['docs', '/docs_ai/v1/documents', '', 'POST'],
  ['docs', '/docs_ai/v1/documents/:doc', '', 'PUT'],
  ['docs', '/drive/v1/metas/batch_query', 'user_id_type', 'POST', 'read'],
  ['docs', '/drive/v1/medias/:media/preview_download', 'preview_type extra'],
  ['docs', '/drive/v1/files/:file/comments', `file_type is_solved is_whole user_id_type ${PAGE}`],
  ['docs', '/drive/v1/files/:file/comments/:comment/replies', `file_type user_id_type ${PAGE}`],
  ['docs', '/wiki/v2/spaces', `lang ${PAGE}`],
  ['docs', '/wiki/v2/spaces/node_by_token', 'token obj_type'],
  ['docs', '/wiki/v2/spaces/:space', 'lang'],
  ['docs', '/wiki/v2/spaces/:space/nodes', `parent_node_token ${PAGE}`],
  ['docs', '/wiki/v2/spaces/:space/nodes', '', 'POST'],
  // Spreadsheets: reading and writing use two addresses
  ['sheets', '/sheet_ai/v2/spreadsheets/:sheet/tools/invoke_read', '', 'POST', 'read'],
  ['sheets', '/sheet_ai/v2/spreadsheets/:sheet/tools/invoke_write', '', 'POST'],
  // Bases
  ['base', '/base/v3/bases/:base'],
  ['base', '/base/v3/bases/:base/blocks/list', '', 'POST', 'read'],
  ['base', '/base/v3/bases/:base/data/query', '', 'POST', 'read'],
  ['base', '/base/v3/bases/:base/tables', 'limit offset'],
  ['base', TABLE],
  ['base', `${TABLE}/fields`, 'limit offset'],
  ['base', `${TABLE}/fields/:field`],
  ['base', `${TABLE}/views`, 'limit offset'],
  ['base', `${TABLE}/views/:view`],
  ['base', `${TABLE}/records`, 'limit offset field_id view_id filter sort'],
  ['base', `${TABLE}/records/search`, '', 'POST', 'read'],
  ['base', `${TABLE}/records/batch_get`, '', 'POST', 'read'],
  ['base', `${TABLE}/records`, '', 'POST'],
  ['base', `${TABLE}/records/batch_create`, '', 'POST'],
  ['base', `${TABLE}/records/:record`, '', 'PATCH'],
];

export const FEISHU_RESOURCES = ['docs', 'sheets', 'base'];

const route = ([resource, path, query, method, access]: Row): Route => ({
  path,
  resource,
  ...(method ? { method: [method] } : {}),
  ...(query ? { query: query.split(' ') } : {}),
  ...(access ? { access } : {}),
});

/** sensitive: readable only by chosen groups. */
export function feishuSystem(o: { appId: string; key?: string; host?: string; sensitive?: boolean }): SystemConfig {
  return parseSystem({
    name: 'feishu',
    category: 'chat',
    about: tr`Feishu docs, wikis, sheets and bases: use lark-cli with --as bot, no login needed; see lark-cli skills list and lark-cli skills read <name> for usage`,
    hosts: [o.host ?? 'open.feishu.cn'],
    api: '/open-apis',
    issue: { kind: 'feishu-app', id: o.appId, key: o.key ?? KEY },
    routes: ROWS.map(route),
    resources: o.sensitive ? [] : FEISHU_RESOURCES,
    ...(o.sensitive ? { sensitive: FEISHU_RESOURCES } : {}),
  });
}

const KEY = 'feishu-docs';

export const feishu: Template = {
  category: 'chat',
  vendor: tr`Feishu`,
  part: tr`Docs`,
  about: tr`Searches and reads docs, wikis, sheets and bases with the official command line lark-cli; writing needs approval.`,
  site: 'https://open.feishu.cn/app',
  prepare: [
    tr`Create a separate custom app for documents. Do not use the bot's app.`,
    tr`Enable these permissions: view wikis \`wiki:wiki:readonly\`, view new docs \`docx:document:readonly\`, search docs \`search:docs:read\`. To read tables, also enable \`sheets:spreadsheet:readonly\` and \`bitable:app:readonly\`. Create a version and publish it.`,
    tr`In the member settings of the wiki, add the app as a member who can read.`,
  ],
  caution: tr`Whatever the app can read is open to all enabled groups, and groups cannot be told apart by wiki. Only add the app to wikis that all of these groups may read.`,
  key: KEY,
  fields: [
    { name: 'appId', label: 'App ID', example: 'cli_xxx' },
    { name: 'secret', label: 'App Secret', secret: true },
  ],
  make: ({ appId = '' }, sensitive) => feishuSystem({ appId, key: KEY, sensitive }),
};
