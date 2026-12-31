// Reads cards sent by others: takes the visible text out of the card JSON line by line instead of handing the JSON to
// the agent.
// Our own cards do not need this: the session layer replaces them by message id with what was said at the time
// (Replies.recall).
// Feishu returns three forms: the card as it was sent (when the API is called with
// card_msg_content_type=user_card_content), rewritten lines of nodes without that, and
// either of them wrapped in json_card. When there is no content, there is only a sentence asking to upgrade the client,
// which is treated as empty.
import { tr } from '../lang/index.ts';

type Node = Record<string, unknown>;

/** The sentence the platform returns when it does not provide the content. */
const NOTHING = /请升级至最新版本客户端|请升级到最新版本/;
/** The keys that hold other content, in reading order. */
const INSIDE = [
  ...['header', 'title', 'subtitle', 'body', 'property', 'text', 'content'],
  ...['fields', 'columns', 'elements', 'i18n_elements', 'zh_cn', 'extra', 'actions'],
];
const MAX_DEPTH = 20;

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const word = (v: unknown) => (typeof v === 'string' ? v : '');

function urlOf(n: Node): string {
  const jump = (Array.isArray(n.behaviors) ? n.behaviors : []).find((b) => isNode(b) && b.type === 'open_url');
  return word(n.href) || word(n.url) || word(isNode(jump) && jump.default_url);
}

/** Tables become one line per row, starting with the column names. */
function table({ columns, rows }: Node): string[] {
  const cols = (Array.isArray(columns) ? columns : []).filter(isNode);
  const cell = (v: unknown) => (isNode(v) || Array.isArray(v) ? walk(v, 1).join(' ') : String(v ?? ''));
  const lines = (Array.isArray(rows) ? rows : []).filter(isNode);
  return [
    cols.map((c) => word(c.display_name) || word(c.name)).join(' | '),
    ...lines.map((r) => cols.map((c) => cell(r[word(c.name)])).join(' | ')),
  ];
}

/** The text in one node, one line per item. */
function walk(v: unknown, depth: number): string[] {
  if (depth > MAX_DEPTH) return [];
  if (typeof v === 'string') return [v];
  // In an array of arrays, the inner array is a single line.
  if (Array.isArray(v))
    return v.flatMap((x) => (Array.isArray(x) ? [x.flatMap((y) => walk(y, depth + 1)).join('')] : walk(x, depth + 1)));
  if (!isNode(v)) return [];
  if (v.tag === 'img' || v.tag === 'image') return [tr`[image]`];
  if (v.tag === 'at') return [`@${word(v.user_name) || word(v.user_id)}`];
  if (v.tag === 'table') return table(v);
  const url = v.tag === 'button' || v.tag === 'a' ? urlOf(v) : '';
  const said = INSIDE.filter((k) => k in v).flatMap((k) => walk(v[k], depth + 1));
  // Buttons that only work on the card mean nothing here; those that open a URL are kept.
  if (v.tag === 'button') return url ? [tr`${said.join('')} (${url})`] : [];
  return url ? [tr`${said.join('')} (${url})`] : said;
}

/** The text on a card; empty if the platform did not provide the content. */
export function cardText(card: unknown): string {
  let v = card;
  if (isNode(v) && typeof v.json_card === 'string') {
    try {
      v = JSON.parse(v.json_card);
    } catch {
      return '';
    }
  }
  const lines = walk(v, 0).map((l) => l.trim());
  return lines.filter((l) => l && !NOTHING.test(l)).join('\n');
}
