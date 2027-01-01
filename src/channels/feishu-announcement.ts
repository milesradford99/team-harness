// The announcement of a group (D-128). Every turn asks for its version; the content is only fetched again when the
// version has changed, so an edit counts from the next turn on and an unchanged one costs a single request.
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import { type DocxBlock, docText, docxText, peopleIn } from './feishu-announcement-text.ts';
import { FeishuApiError, type FeishuHttp, NO_PERMISSION } from './feishu-http.ts';

/**
 * How long a turn waits for it at most, usually alongside the message history. Fetching goes on after that, for the
 * next turn.
 */
const WAIT_MS = 5000;

export interface AnnouncementDeps {
  http: FeishuHttp;
  /** People in it only have an open_id. */
  name: (chatId: string, openId: string) => Promise<string | undefined>;
  warn: (msg: string) => void;
}

export class FeishuAnnouncements {
  readonly #d: AnnouncementDeps;
  readonly #kept = new Map<string, { version: string; text: string }>();
  /** What was already logged for each group: a missing permission would otherwise be logged every turn. */
  readonly #warned = new Map<string, string>();

  constructor(d: AnnouncementDeps) {
    this.#d = d;
  }

  /** As Markdown, empty if there is none; undefined if it cannot be read, which is logged. */
  async read(chat: string): Promise<string | undefined> {
    const reading = this.#read(chat).then(
      (text) => {
        this.#warned.delete(chat);
        return text;
      },
      (e: Error) => this.#failed(chat, e),
    );
    const late = Symbol();
    const r = await Promise.race([reading, delay(WAIT_MS, late, { ref: false })]);
    return typeof r === 'symbol' ? this.#failed(chat, new Error(tr`not finished within ${WAIT_MS / 1000} seconds`)) : r;
  }

  #failed(chat: string, e: Error): undefined {
    const denied = e instanceof FeishuApiError && NO_PERMISSION.has(e.code);
    const why = denied ? tr`the Feishu app is missing the permission im:chat.announcement:read` : e.message;
    if (this.#warned.get(chat) === why) return;
    this.#warned.set(chat, why);
    this.#d.warn(tr`Cannot read the announcement of group ${chat}; tasks go on without it: ${why}`);
  }

  async #read(chat: string): Promise<string> {
    const { docx, version } = await this.#version(chat);
    const kept = this.#kept.get(chat);
    if (kept?.version === version) return kept.text;
    const content = docx ? await this.#blocks(chat) : await this.#legacy(chat);
    const people = peopleIn(typeof content === 'string' && content ? JSON.parse(content) : content);
    const names = new Map(await Promise.all(people.map(async (id) => [id, await this.#d.name(chat, id)] as const)));
    const nameOf = (id: string) => names.get(id);
    const text = typeof content === 'string' ? docText(content, nameOf) : docxText(content, nameOf);
    this.#kept.set(chat, { version, text });
    return text;
  }

  /**
   * Which format the group's announcement has and its version, which changes with every edit. Works for both formats.
   * https://open.feishu.cn/document/group/upgraded-group-announcement/chat-announcement/get
   */
  async #version(chatId: string): Promise<{ docx: boolean; version: string }> {
    type Info = { announcement_type?: string; revision_id?: number };
    const { data } = await this.#d.http.call<Info>('GET', `/open-apis/docx/v1/chats/${chatId}/announcement`);
    const { announcement_type: type, revision_id: revision } = data ?? {};
    if (!type || revision === undefined) throw new Error(tr`Feishu did not return the version of the announcement.`);
    return { docx: type === 'docx', version: `${type}:${revision}` };
  }

  /** The content of an upgraded announcement. */
  async #blocks(chatId: string): Promise<DocxBlock[]> {
    const out: DocxBlock[] = [];
    let token: string | undefined;
    do {
      const r = await this.#d.http.call<{ items?: DocxBlock[]; has_more?: boolean; page_token?: string }>(
        'GET',
        `/open-apis/docx/v1/chats/${chatId}/announcement/blocks`,
        { params: { page_size: 500, ...(token ? { page_token: token } : {}) } },
      );
      out.push(...(r.data?.items ?? []));
      token = r.data?.has_more ? r.data.page_token : undefined;
    } while (token);
    return out;
  }

  /** The content of a legacy announcement, which is JSON; empty if nothing was ever written. */
  async #legacy(chatId: string): Promise<string> {
    const r = await this.#d.http.call<{ content?: string }>('GET', `/open-apis/im/v1/chats/${chatId}/announcement`);
    return r.data?.content ?? '';
  }
}
