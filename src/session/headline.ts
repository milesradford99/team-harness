// Takes the card's title and the links to pull requests from the agent's answer. All pure functions.
import type { Card } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The longest a title may be; about two or three lines on a phone. */
const MAX_HEADLINE = 60;
export const DONE = tr`Done`;

/**
 * Returns the first line of the answer if it is short enough, otherwise only its first sentence: without Markdown and a
 * link at the end, and with paths cut to the file name.
 * Lists, code, links and lines that introduce what follows do not count.
 */
export function firstLine(answer: string): string | undefined {
  const line = answer.trim().split('\n', 1)[0] ?? '';
  const plain = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*`]/g, '')
    // "Fixed, the PR is open: link": the link has its own button.
    .replace(/^(.{4,}?)[\s：:，,]*https?:\/\/\S+$/, '$1')
    // Links inside a sentence keep only the domain; a line that is just a link does not count.
    .replace(/https?:\/\/([^/\s，。）)]+)[^\s，。）)]*/g, (_, host: string) =>
      line.search(/https?:/) > 3 ? host : '://',
    )
    .replace(/(?:[\w.@-]+\/)+(?=[\w@-]+\.\w)/g, '')
    .trim();
  if (line.startsWith('```') || /^([-+>|]|\d+[.)、])/.test(plain) || /[:：]$|:\/\//.test(plain)) return undefined;
  const short = [plain, /^.*?(?:[。！？]|[.!?](?=\s))/.exec(plain)?.[0]].find((s) => s && s.length <= MAX_HEADLINE);
  return short?.replace(/[。.]$/, '');
}

/**
 * The first line is the conclusion and details follow: it becomes the title. If the title is the first line as it is,
 * the text does not repeat it; if it was shortened, the text stays complete.
 */
export function headline(answer: string): { title: string; rest: string } {
  const text = answer.trim();
  const at = text.indexOf('\n');
  const title = at < 0 ? undefined : firstLine(text);
  if (!title) return { title: DONE, rest: text };
  const same =
    text
      .slice(0, at)
      .replace(/^#{1,6}\s+|[*`]/g, '')
      .trim()
      .replace(/[。.]$/, '') === title;
  return { title, rest: same ? text.slice(at).trim() : text };
}

/** The pull requests mentioned in the answer, each once. */
export const changesIn = (answer: string): string[] => [
  ...new Set(answer.match(/https?:\/\/[^\s)\]>"'，。）]+?\/(?:pull|pulls|merge_requests)\/\d+/g)),
];

/** The pull request in the answer gets its own button. */
export function changeLink(answer: string): Card['link'] {
  const [url] = changesIn(answer);
  return url ? { label: url.includes('/merge_requests/') ? tr`View MR` : tr`View PR`, url } : undefined;
}
