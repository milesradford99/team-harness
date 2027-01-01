// Group announcements in the Feishu mock (D-128), as documented: one API says which format a group has and its version,
// and each format has its own API for the content, which refuses the other one.
// https://open.feishu.cn/document/group/upgraded-group-announcement/group-announcement-overview
import { type App, openIdIn, plainId } from './mock-feishu-apps.ts';

/** A block without its ids; inside are the blocks it contains. */
export interface Block {
  inside?: Block[];
  [kind: string]: unknown;
}

/** The content of a text block: plain text, or elements as Feishu gives them. */
export const run = (...parts: (string | object)[]) => ({
  elements: parts.map((p) => (typeof p === 'string' ? { text_run: { content: p, text_element_style: {} } } : p)),
  style: { align: 1 },
});

/** Blocks as the API lists them: flat, each naming its children. */
export function listed(chat: string, content: Block[]) {
  const out: Record<string, unknown>[] = [];
  const add = (b: Block, id: string, parent: string) => {
    const { inside = [], ...own } = b;
    const children = inside.map((_, i) => `${id}_${i}`);
    const table = own.table as object | undefined;
    out.push({
      ...{ block_id: id, block_type: 0, parent_id: parent, ...(children.length ? { children } : {}) },
      ...own,
      ...(table ? { table: { ...table, cells: children } } : {}),
    });
    for (const [i, c] of inside.entries()) add(c, children[i] as string, id);
  };
  add({ page: run(''), inside: content }, chat, '');
  return out;
}

const DENIED = { code: 99991672, msg: 'Access denied. One of the following scopes is required' };

export class MockAnnouncements {
  /** Apps without the permission im:chat.announcement:read. */
  readonly denied = new Set<string>();
  /** How many blocks a page has. */
  pageSize = 500;
  readonly #all = new Map<string, { revision: number; content: Block[] | string }>();

  /** A string is the JSON of a legacy announcement, a list the blocks of an upgraded one. */
  set(chat: string, content: Block[] | string) {
    this.#all.set(chat, { revision: (this.#all.get(chat)?.revision ?? 1) + 1, content });
  }

  /** undefined for anything that is not about announcements. */
  api(app: App, u: URL): unknown {
    const [, family, chat = '', blocks] =
      /^\/open-apis\/(docx|im)\/v1\/chats\/([^/]+)\/announcement(\/blocks)?$/.exec(u.pathname) ?? [];
    if (!family) return undefined;
    if (this.denied.has(app.id)) return DENIED;
    const { revision, content } = this.#all.get(chat) ?? { revision: 1, content: [] };
    const legacy = typeof content === 'string';
    if (family === 'im')
      return legacy
        ? { code: 0, data: { content, revision: String(revision) } }
        : { code: 232097, msg: 'Unable to operate docx type chat announcement.' };
    if (!blocks) return { code: 0, data: { revision_id: revision, announcement_type: legacy ? 'doc' : 'docx' } };
    if (legacy) return { code: 1772006, msg: 'announcement type is not supported' };
    const all = listed(chat, content);
    const from = Number(u.searchParams.get('page_token') || 0);
    const size = Math.min(Number(u.searchParams.get('page_size')) || 500, this.pageSize);
    const more = from + size < all.length;
    // People are given as the open_id of the app that asks.
    const items = JSON.parse(
      JSON.stringify(all.slice(from, from + size), (k, v) =>
        k === 'user_id' ? openIdIn(app.at, plainId(String(v))) : v,
      ),
    );
    return { code: 0, data: { items, has_more: more, ...(more ? { page_token: String(from + size) } : {}) } };
  }
}
