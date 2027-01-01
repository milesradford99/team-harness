// Draws channel-independent cards as Feishu card JSON 2.0. Facts written by the service are always plain text, because
// they contain names and request URLs that must not turn into mentions or links;
// only the agent's answer uses Markdown, after handling anything that would notify people or fail to render.
import type { Card, CardButton, CardPanel, CardTone, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { buttonRow, type FeishuButton, opens, withPrimary } from './feishu-buttons.ts';
import { boxOf, formOf } from './feishu-form.ts';
import { safeMarkdown } from './feishu-markdown.ts';
import { isPlain } from './feishu-places.ts';
import { literal, plain, small, smallText, strong, text } from './feishu-text.ts';

export { safeMarkdown } from './feishu-markdown.ts';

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

const QUIET = { style: 'quiet' } as const;
const ARROW = { tag: 'standard_icon', token: 'down-small-ccm_outlined', color: 'grey' };
/** The most characters in one collapsible panel. */
const MAX_PANEL = 2000;
const clip = (s: string) => (s.length > MAX_PANEL ? `${s.slice(0, MAX_PANEL)}…` : s);
/**
 * Up to 16 options can each come with a drawing, which together with a long answer would exceed the 30 KB of a card,
 * and then nothing could be sent at all. They share this much, and one that is longer ends in "…".
 */
const MAX_DRAWINGS_BYTES = 6 * 1024;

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

/** Lines that would end the code block early are left out; they only mark code inside the drawing. */
function drawing({ lines }: CardPanel, max: number) {
  const all = lines
    .join('\n')
    .split('\n')
    .filter((l) => !/^\s*(`{3,}|~{3,})/.test(l));
  const [head = '', ...more] = splitText(all.join('\n'), max);
  return { tag: 'markdown', content: `\`\`\`\n${head}${more.length ? '\n…' : ''}\n\`\`\`` };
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
  !card.chat || card.task || flat(card) || (card.tone === 'done' && card.answer) ? [] : [strong(card.title)];

/** The buttons below the card: its link, its own, and the way to the thread it is about. */
function mainButtons(card: Card, o: CardPlace, button: (b: CardButton) => FeishuButton): FeishuButton[] {
  const { link, about } = card;
  // While a question is open, answering it is the next step and not the link.
  const aside = card.form || card.box ? QUIET : {};
  const url = link?.inside ? inFeishu(link.url, o.appLink) : (link?.url ?? '');
  // When the card is about a task, the task name is the way in.
  const way = card.task ? undefined : about;
  const open = way?.thread ? tr`Open thread` : tr`Open chat`;
  return withPrimary([
    ...(link ? [{ label: link.label, does: opens(url), ...aside }] : []),
    ...card.buttons.map(button),
    ...(way ? [{ label: open, does: opens(threadLink(way, o)), ...QUIET }] : []),
  ]);
}

/** What the service notes, as one block at the end. */
function ending({ asides = [], note }: Card): object[] {
  const lines = [...asides, ...(note ? [note] : [])];
  return lines.length ? [small(lines.join('\n'))] : [];
}

export function renderCard(card: Card, o: CardPlace) {
  const working = card.tone === 'working';
  // The callback value carries the card id and the thread, so clicks are still recognized after the service restarts.
  const thread = o.thread === undefined ? {} : { th_thread: o.thread };
  const calls = (button: string) => ({ type: 'callback', value: { th_card: card.id, th_button: button, ...thread } });
  const callback = (b: CardButton) => calls(b.value);
  const button = (b: CardButton): FeishuButton => ({ ...b, does: callback(b) });
  const body = (p: CardPanel) => clip(p.lines.join('\n'));
  const spread = flat(card);
  const share = MAX_DRAWINGS_BYTES / Math.max(1, card.panels.filter((p) => p.code).length);
  const panel = (p: CardPanel): object[] =>
    spread
      ? [small(body(p))]
      : [
          {
            tag: 'collapsible_panel',
            expanded: false,
            header: { title: smallText(p.title), icon: ARROW, icon_position: 'right', icon_expanded_angle: -180 },
            elements: [
              ...(p.lines.length ? [p.code ? drawing(p, share) : small(body(p))] : []),
              ...buttonRow((p.buttons ?? []).map(button)),
            ],
          },
        ];
  const answer =
    !!card.answer && (o.plainAnswer ? text(card.answer) : { tag: 'markdown', content: safeMarkdown(card.answer) });
  const elements = [
    ...opening(card, o),
    ...(spread ? card.panels.flatMap(panel) : []),
    ...(answer ? [{ ...answer, element_id: ANSWER_ID }] : []),
    ...outcome(card),
    ...(card.form ? [formOf(card, card.form, callback(card.form.submit))] : []),
    ...(card.lines.length ? [text(card.lines.join('\n'))] : []),
    ...buttonRow(mainButtons(card, o, button)),
    ...(card.box ? [boxOf(card.box, calls(card.box.submit).value)] : []),
    ...(spread ? [] : card.panels.flatMap(panel)),
    ...ending(card),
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
