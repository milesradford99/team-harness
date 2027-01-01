// Feishu message formats: turns received messages into plain text, tells whether the bot is mentioned, and writes what
// the service says in Feishu's format.
// See feishu-card-format.ts for sending cards and feishu-card-text.ts for reading cards sent by others.

import { tr } from '../lang/index.ts';
import { cardText } from './feishu-card-text.ts';
import { feishuMarkdown } from './feishu-markdown.ts';

type Mention = { key: string; id: string | { open_id?: string }; name?: string };
type PostNode = {
  tag: string;
  text?: string;
  user_id?: string;
  user_name?: string;
  href?: string;
};

/** Message types whose content cannot be seen, in words people understand. */
const KINDS: Record<string, string> = {
  image: tr`image`,
  img: tr`image`,
  file: tr`file`,
  folder: tr`folder`,
  audio: tr`audio`,
  media: tr`video`,
  sticker: tr`sticker`,
  interactive: tr`card`,
  merge_forward: tr`merged forward`,
};
const placeholder = (type: string, name?: string) => `[${KINDS[type] ?? type}${name ? ` ${name}` : ''}]`;

const mentionId = (m: Mention) => (typeof m.id === 'string' ? m.id : m.id.open_id);

/**
 * The text of a rich text message (post), joined by line. Starting a topic directly in a topic group from the Feishu
 * client sends rich text.
 * The user_id of an at node is the same placeholder as in mentions (`@_user_1`); at replaces it with a name.
 */
function postText(content: unknown, at: (n: PostNode) => string): string {
  const c = content as {
    content?: PostNode[][];
    title?: string;
    zh_cn?: { content?: PostNode[][]; title?: string };
  };
  const body = c.content ?? c.zh_cn?.content ?? [];
  const node = (n: PostNode): string => {
    if (n.tag === 'at') return at(n);
    return KINDS[n.tag] ? placeholder(n.tag) : (n.text ?? n.href ?? '');
  };
  const title = c.title ?? c.zh_cn?.title;
  return [...(title ? [title] : []), ...body.map((line) => [line].flat().map(node).join(''))].join('\n');
}

/**
 * Turns a received message into text. Mentions of the bot are removed, mentions of others become `@name`.
 * Unknown types become `[type]`, so the agent knows there is something it cannot see.
 */
export function parseContent(msgType: string, content: string, mentions: Mention[] = [], botOpenId = '') {
  let mentionsBrain = false;
  const isBrain = (id: string | undefined) => !!botOpenId && id === botOpenId;
  const byKey = new Map(mentions.map((m) => [m.key, m]));
  const say = (id: string | undefined, name: string | undefined) => {
    mentionsBrain ||= isBrain(id);
    return isBrain(id) ? '' : `@${name || id || ''}`;
  };
  const known = (m: Mention) => say(mentionId(m), m.name);
  const at = (n: PostNode) => {
    const m = byKey.get(n.user_id ?? '');
    return m ? known(m) : say(n.user_id, n.user_name);
  };
  let text: string;
  try {
    const v = JSON.parse(content) as { text?: string; file_name?: string };
    if (msgType === 'text') text = v.text ?? '';
    else if (msgType === 'post') text = postText(v, at);
    else if (msgType === 'interactive')
      text = `${placeholder(msgType)} ${cardText(v) || tr`(Feishu did not provide the content)`}`;
    else text = placeholder(msgType, v.file_name);
  } catch {
    text = placeholder(msgType);
  }
  // Matches whole placeholders in one pass: replacing them one by one would let @_user_1 also replace the start of
  // @_user_10.
  if (msgType === 'text')
    text = text.replace(/@_user_\d+/g, (key) => (byKey.has(key) ? known(byKey.get(key) as Mention) : key));
  return { text: text.replace(/\s+/g, (s) => (s.includes('\n') ? '\n' : ' ')).trim(), mentionsBrain };
}

/**
 * What the service says is sent as an md node in rich text, so that Markdown (code blocks, lists) renders. An `<at>`
 * inside would really mention people, so it is broken up; text written by the agent goes through here too.
 */
export const postContent = (md: string) => {
  const text = feishuMarkdown(md).replace(/<(?=\/?at\b)/gi, '＜');
  return JSON.stringify({ zh_cn: { content: [[{ tag: 'md', text }]] } });
};

/**
 * A sentence that notifies someone: the mention first, then the text. An md node cannot share a line with anything
 * else, so the text is plain.
 */
export const mentionContent = (unionIds: string[], text: string) =>
  JSON.stringify({
    zh_cn: { content: [[...unionIds.map((id) => ({ tag: 'at', user_id: id })), { tag: 'text', text: ` ${text}` }]] },
  });
