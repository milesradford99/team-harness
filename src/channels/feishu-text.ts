// The type on Feishu cards (D-133). There are two sizes: 14 px for everything to be read, with what it is about in bold,
// and 12 px in grey for how it went. They are decided here and nowhere else, so that cards never mix others.
export const plain = (content: string) => ({ tag: 'plain_text', content });

export const text = (content: string) => ({ tag: 'div', text: plain(content) });

/** As the text of an element, such as the title of a panel. */
export const smallText = (content: string) => ({ ...plain(content), text_size: 'notation', text_color: 'grey' });
export const small = (content: string) => ({ tag: 'div', text: smallText(content) });

/**
 * When text from the service goes into Markdown, characters that would turn into formatting, links or mentions are
 * encoded (the table in Feishu's "Rich text component" documentation).
 */
export const literal = (s: string) =>
  s.replace(/[\\[\]()*_~`<>#:]/g, (c) => (c === '~' ? '&sim;' : `&#${c.charCodeAt(0)};`));

/** What this part of the card is about: its state, or a question. Bold does not reach across lines. */
export const strong = (content: string) => ({
  tag: 'markdown',
  content: content
    .split('\n')
    .map((l) => l.trim() && `**${literal(l.trim())}**`)
    .join('\n'),
});
