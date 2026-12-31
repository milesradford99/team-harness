// Several apps in the Feishu mock (D-88): the IDs of the same person and the same bot as seen by each app.
/**
 * A Feishu app. A person's open_id differs per app while their cross-app ID (union_id) is the same; IDs in tests are
 * all from the first app.
 */
export interface App {
  id: string;
  secret: string;
  name: string;
  bot: string;
  token: string;
  /** Its position, starting from 0. */
  at: number;
}
/** A person's open_id in the app at position at. */
export const openIdIn = (at: number, id: string) => (at ? id.replace(/^ou_/, `ou_app${at}_`) : id);
export const unionId = (id: string) => id.replace(/^ou_/, 'on_');
/** Turns any app's ID, or a cross-app ID, back into the first app's. */
export const plainId = (id: string) => id.replace(/^(ou_app\d+_|on_)/, 'ou_');
/** A person's private chats: one per bot. */
export const p2p = (at: number, id: string) => `p2p${at || ''}_${plainId(id)}`;

/** The API returns the kind of ID asked for: by default the open_id in this app. */
export const personIn = (at: number, kind: string | null, id: string) =>
  kind === 'union_id' ? unionId(plainId(id)) : openIdIn(at, id);

interface Seen {
  msg_type: string;
  body: { content: string };
  sender: { id: string };
  mentions?: { key: string; id: string; id_type: string; name: string }[];
}
interface Asked {
  card: string;
  /** The sender's name, given only when asked for. */
  name: string | undefined;
  q: URLSearchParams;
}

/**
 * By default the history API gives only this sentence for new-style cards, like the real Feishu; with
 * card_msg_content_type=user_card_content it gives the card as sent.
 */
const DOWNGRADED = { title: '', elements: [[{ tag: 'text', text: '请升级至最新版本客户端，以查看内容' }]] };

/** What a message looks like when the app at position at fetches the history. */
export function seenBy(at: number, m: Seen, { card, name, q }: Asked) {
  const people = q.get('user_id_type');
  const named = name && q.get('with_sender_name') === 'true' ? { sender_name: name } : {};
  const ats = m.sender.id.startsWith('cli_') && m.msg_type === 'post' ? mentioned(m.body.content) : undefined;
  const mentions = (m.mentions ?? ats)?.map((x) => ({ ...x, id: personIn(at, people, x.id) }));
  const whole = q.get('card_msg_content_type') === 'user_card_content' ? card : JSON.stringify(DOWNGRADED);
  return {
    ...m,
    body: { content: m.msg_type === 'interactive' ? whole : m.body.content },
    sender: { ...m.sender, id: personIn(at, people, m.sender.id), ...named },
    ...(mentions ? { mentions } : {}),
  };
}

/** Who is mentioned in a bot's rich text. */
function mentioned(content: string) {
  const { zh_cn: zh } = JSON.parse(content) as { zh_cn?: { content: { tag: string; user_id?: string }[][] } };
  const people = (zh?.content ?? []).flat().flatMap((n) => (n.tag === 'at' && n.user_id ? [n.user_id] : []));
  return people.map((id, i) => ({ key: `@_user_${i + 1}`, id: plainId(id), id_type: 'open_id', name: id }));
}

/**
 * Groups that need approval to join; apps without permission to add people; groups that return no thread ID after a
 * reply starts a thread.
 */
export interface Quirks {
  approvals: Set<string>;
  cannotInvite: Set<string>;
  silentTopics: Set<string>;
}
interface Rooms {
  members: Map<string, [string, string][]>;
  botsIn: Map<string, string[]>;
  names: Map<string, string>;
  external: Set<string>;
  quirks: Quirks;
}
/** Which app is asking about which group, with which kind of ID. */
interface About {
  chat: string;
  kind: string | null;
  app: App;
}

const OUTSIDE = { code: 232011, msg: 'Operator can NOT be out of the chat.' };
const outside = ({ botsIn }: Rooms, { chat, app }: About) => botsIn.get(chat)?.includes(app.id) === false;

/**
 * Group information. An app outside the group gets only the name and the like, without whether the group is external,
 * as documented.
 */
function chatInfo(rooms: Rooms, about: About) {
  const { members, names, external } = rooms;
  const { chat } = about;
  if (!members.has(chat)) return { code: 232006, msg: 'chat not found' };
  const name = names.get(chat) ?? chat;
  return { code: 0, data: outside(rooms, about) ? { name } : { name, external: external.has(chat) } };
}

function membersOf(rooms: Rooms, about: About) {
  if (outside(rooms, about)) return OUTSIDE;
  const all = rooms.members.get(about.chat) ?? [];
  const items = all.map(([id, name]) => ({ member_id: personIn(about.app.at, about.kind, id), name }));
  return { code: 0, data: { items, has_more: false, page_token: '' } };
}

/**
 * Adding people or bots to a group; the app itself must be in it. Names come from other groups, and unknown people
 * count as outside the app's availability.
 */
function invite(rooms: Rooms, about: About, ids: string[]) {
  const { members, botsIn, quirks } = rooms;
  const { chat, kind, app } = about;
  if (quirks.cannotInvite.has(app.id))
    return { code: 99991672, msg: 'Access denied. One of the following scopes is required' };
  if (outside(rooms, about)) return OUTSIDE;
  if (quirks.approvals.has(chat)) return { code: 0, data: { pending_approval_id_list: ids } };
  if (kind === 'app_id') {
    const inside = botsIn.get(chat);
    if (inside) botsIn.set(chat, [...new Set([...inside, ...ids])]);
    return { code: 0, data: {} };
  }
  const known = [...members.values()].flat();
  const here = members.get(chat) ?? [];
  const found = ids.map((id) => known.find(([own]) => unionId(own) === id));
  const added = found.filter((m) => !!m).filter(([id]) => !here.some(([x]) => x === id));
  members.set(chat, [...here, ...added]);
  return { code: 0, data: { invalid_id_list: ids.filter((_, i) => !found[i]) } };
}

/** The APIs for group information and members; undefined for anything else. */
export function chats(rooms: Rooms, app: App, method: string, u: URL, j: Record<string, unknown>) {
  const [, chat, members] = /^\/open-apis\/im\/v1\/chats\/([^/]+)(\/members)?$/.exec(u.pathname) ?? [];
  if (!chat) return undefined;
  const about = { chat, kind: u.searchParams.get('member_id_type'), app };
  if (!members) return chatInfo(rooms, about);
  return method === 'POST' ? invite(rooms, about, j.id_list as string[]) : membersOf(rooms, about);
}
