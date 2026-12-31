// Draws channel-independent cards as Feishu card JSON 2.0. Facts written by the service are always plain text, because
// they contain names and request URLs that must not turn into mentions or links;
// only the agent's answer uses Markdown, after handling anything that would notify people or fail to render.
import type { Card, CardButton, CardPanel, CardTone, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { isPlain } from './feishu-places.ts';

/** The id of the element holding the answer; streaming updates only write to it. */
export const ANSWER_ID = 'answer';
/**
 * A card can be at most 30 KB. The answer may use this many bytes; the rest is left for other content and JSON
 * escaping.
 */
const MAX_ANSWER_BYTES = 16 * 1024;

const TEMPLATE: Record<CardTone, string> = {
  working: 'blue',
  waiting: 'orange',
  done: 'green',
  failed: 'red',
  info: 'grey',
};

const ARROW = { tag: 'standard_icon', token: 'down-small-ccm_outlined' };
/** The most characters in one collapsible panel. */
const MAX_PANEL = 2000;
const clip = (s: string) => (s.length > MAX_PANEL ? `${s.slice(0, MAX_PANEL)}…` : s);

const plain = (content: string) => ({ tag: 'plain_text', content });
const text = (content: string) => ({ tag: 'div', text: plain(content) });
const small = (content: string) => ({
  tag: 'div',
  text: { ...plain(content), text_size: 'notation', text_color: 'grey' },
});

/**
 * Escapes angle-bracket tags outside code (`<at>` really mentions people) and turns images into links (Feishu only
 * shows images that were uploaded first).
 */
export function safeMarkdown(md: string): string {
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/!\[([^\]]*)\]\(/g, (_, alt) => `[${alt || tr`image`}](`).replace(/<(?=[a-z/])/gi, '&#60;'),
    )
    .join('');
}

/**
 * Splits an answer that is too long at a paragraph: the first part goes on the card, the rest follows as ordinary
 * messages.
 */
export function splitText(md: string, max = MAX_ANSWER_BYTES): string[] {
  const parts: string[] = [];
  let rest = md;
  while (Buffer.byteLength(rest) > max) {
    // Splitting by bytes may cut a character in half; drop the replacement character at the end.
    const head = Buffer.from(rest)
      .subarray(0, max)
      .toString('utf8')
      .replace(/\uFFFD+$/, '');
    const at = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('\n'));
    const cut = at > head.length / 2 ? at : head.length;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  return [...parts, rest];
}

export interface CardPlace {
  /** The thread the card is in; the main chat is an empty string, and cards sent to one person have none. */
  thread: string | undefined;
  /** The domain used in links that open a place in Feishu. */
  appLink: string;
  /** The position of the latest message in a thread (feishu-ends.ts). */
  end: (t: ThreadRef) => number;
  /** Uses a streaming card: the answer appears as it is written. */
  stream: boolean;
  /** Shows the answer as plain text, used when Feishu rejects the Markdown. */
  plainAnswer?: boolean;
}

/**
 * A link that opens a thread at its latest message in the Feishu client. The parameters follow the official
 * command-line tool; desktop and mobile each understand their own set. Outside a thread it opens the chat.
 */
export function threadLink(t: ThreadRef, { appLink, end }: Pick<CardPlace, 'appLink' | 'end'>): string {
  if (!t.thread || isPlain(t.thread)) return `${appLink}/client/chat/open?openChatId=${t.space}`;
  const q = new URLSearchParams({
    openthreadid: t.thread,
    openchatid: t.space,
    open_thread_id: t.thread,
    open_chat_id: t.space,
    thread_position: String(end(t)),
  });
  return `${appLink}/client/thread/open?${q}`;
}

/**
 * Opens a web page inside Feishu instead of the system browser: a Feishu tab on desktop, while mobile ignores mode.
 * The whole URL is encoded, including anything after `#` (Feishu documentation, "Open a specified URL in the in-app
 * web-view").
 */
const inFeishu = (url: string, appLink: string) =>
  `${appLink}/client/web_url/open?mode=appCenter&url=${encodeURIComponent(url)}`;

/**
 * When text from the service goes into Markdown, characters that would turn into formatting, links or mentions are
 * encoded (the table in Feishu's "Rich text component" documentation).
 */
const literal = (s: string) => s.replace(/[\\[\]()*_~`<>#:]/g, (c) => (c === '~' ? '&sim;' : `&#${c.charCodeAt(0)};`));

/**
 * Cards that show their steps expanded: a running one is updated as a whole all the time, which would close a panel; a
 * stopped one keeps the way it looked.
 */
const flat = (card: Card) => card.tone === 'working' || !!card.frozen;

/** What a card without a header starts with: who to notify, which task it is about, what is being done. */
function opening(card: Card, place: CardPlace): object[] {
  const { chat, at = [], task, about, topics = [], answer, title } = card;
  if (!chat) return [];
  const people = at.map((k) => `<at id=${k.slice(k.indexOf(':') + 1)}></at>`);
  const entrance = (name: string, t: ThreadRef) => `[${literal(name)}](${threadLink(t, place)})`;
  const name = task && (about ? entrance(task, about) : literal(task));
  const entry = name && (answer ? [name] : [`${name} · ${literal(title)}`]);
  // If no thread could be started, the link would only open the chat the reader is already in, so it is left out.
  const sent = topics.filter((t) => !isPlain(t.thread.thread)).map((t) => entrance(t.name, t.thread));
  const lines = [[...people, ...(entry || [])].join(' '), ...sent].filter(Boolean);
  return [
    ...(lines.length ? [{ tag: 'markdown', content: lines.join('\n') }] : []),
    ...(flat(card) && !task ? [small(title)] : []),
  ];
}

/**
 * Without a header, the title goes after the answer: first what was done, then what it is waiting for or what failed. A
 * finished task with an answer needs no more.
 */
const outcome = (card: Card) =>
  !card.chat || card.task || flat(card) || (card.tone === 'done' && card.answer) ? [] : [text(card.title)];

export function renderCard(card: Card, o: CardPlace) {
  const working = card.tone === 'working';
  const button = (b: CardButton) => ({
    tag: 'button',
    text: plain(b.label),
    type: b.style ?? 'default',
    ...(b.confirm ? { confirm: { title: plain(b.label), text: plain(b.confirm) } } : {}),
    // The callback value carries the card id and the thread, so clicks are still recognized after the service restarts.
    behaviors: [
      {
        type: 'callback',
        value: { th_card: card.id, th_button: b.value, ...(o.thread === undefined ? {} : { th_thread: o.thread }) },
      },
    ],
  });
  const open = (label: string, url: string, type = 'default') => ({
    tag: 'button',
    text: plain(label),
    type,
    behaviors: [{ type: 'open_url', default_url: url }],
  });
  const row = (items: object[]) => {
    const columns = items.map((b) => ({ tag: 'column', width: 'auto', elements: [b] }));
    return columns.length ? [{ tag: 'column_set', flex_mode: 'flow', columns }] : [];
  };
  const body = (p: CardPanel) => clip(p.lines.join('\n'));
  const spread = flat(card);
  const panel = (p: CardPanel): object[] =>
    spread
      ? [small(body(p))]
      : [
          {
            tag: 'collapsible_panel',
            expanded: false,
            header: { title: plain(p.title), icon: ARROW, icon_position: 'right', icon_expanded_angle: -180 },
            elements: [...(p.lines.length ? [text(body(p))] : []), ...row((p.buttons ?? []).map(button))],
          },
        ];
  const answer =
    !!card.answer && (o.plainAnswer ? text(card.answer) : { tag: 'markdown', content: safeMarkdown(card.answer) });
  const url = (l: NonNullable<Card['link']>) => (l.inside ? inFeishu(l.url, o.appLink) : l.url);
  const main = [
    ...(card.link ? [open(card.link.label, url(card.link), 'primary')] : []),
    ...card.buttons.map(button),
    // When the card is about a task, the task name is the way in.
    ...(card.about && !card.task
      ? [open(card.about.thread ? tr`Open thread` : tr`Open chat`, threadLink(card.about, o))]
      : []),
  ];
  const elements = [
    ...opening(card, o),
    ...(spread ? card.panels.flatMap(panel) : []),
    ...(answer ? [{ ...answer, element_id: ANSWER_ID }] : []),
    ...outcome(card),
    ...card.lines.map(text),
    ...row(main),
    ...(spread ? [] : card.panels.flatMap(panel)),
    ...(card.note ? [small(card.note)] : []),
  ];
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      // The preview in the chat list.
      summary: { content: card.task && !card.answer ? `${card.task} · ${card.title}` : card.title },
      ...(o.stream && working ? { streaming_mode: true } : {}),
    },
    ...(card.chat ? {} : { header: { title: plain(card.title), template: TEMPLATE[card.tone] } }),
    // A card with only a title has no body, or Feishu leaves a blank area below the title.
    ...(elements.length ? { body: { elements } } : {}),
  };
}
