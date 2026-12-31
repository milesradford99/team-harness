// The format of a note file: `key: value` lines at the top, then the body. Used both for what the agent writes and for
// what the service writes to the repository.
// Paths in the repository mirror the three scopes (D-59): global/, groups/<group>/, people/<person>/.
import { createHash } from 'node:crypto';
import type { Identity } from '../contracts/index.ts';

/**
 * Scope. global: used in threads of all groups; group: this group only; person: only in turns started by that person.
 */
export type NoteKind = 'global' | 'group' | 'person';

export interface NoteText {
  title: string;
  /** One-line summary, used in the index. */
  description: string;
  body: string;
  /** The categories built into auto memory: user, feedback, project, reference. */
  type: string | undefined;
}

export interface NoteFile extends NoteText {
  enabled: boolean;
}

export interface Place {
  kind: NoteKind;
  /** The group or person as written in paths (slug); empty for global notes. */
  owner: string;
}

const TYPES = ['user', 'feedback', 'project', 'reference'];
const oneLine = (s: string, max: number) => [...s.replace(/\s+/g, ' ').trim()].slice(0, max).join('');

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Turns a group or person id into a path segment. If any character was replaced, a hash is added so that two different
 * ids never collide.
 */
export function slug(id: string): string {
  const plain = id.replace(':', '-');
  const safe = plain.replace(/[^\w-]+/g, '_').slice(0, 48);
  return safe === plain ? safe : `${safe}-${sha(id).slice(0, 6)}`;
}

export const personSlug = (who: Identity) => slug(`${who.channel}:${who.id}`);

export function placeOf(path: string): Place | undefined {
  const m = /^(?:global|(groups|people)\/([\w-]+))\/[^/]+\.md$/.exec(path);
  if (!m) return undefined;
  if (!m[1]) return { kind: 'global', owner: '' };
  return { kind: m[1] === 'people' ? 'person' : 'group', owner: m[2] as string };
}

export function pathOf(p: Place, id: number, file: string): string {
  const dir = { global: 'global', group: `groups/${p.owner}`, person: `people/${p.owner}` }[p.kind];
  return `${dir}/${id}-${stem(file)}.md`;
}

/** The readable part of a file name: without the number and the extension. */
export function stem(file: string): string {
  const s = (file.split('/').pop() ?? '')
    .replace(/\.md$/, '')
    .replace(/^n?\d+-/, '')
    .replace(/[^\w-]+/g, '-')
    .slice(0, 40);
  return s || 'note';
}

/**
 * Splits the key-value pairs between `---` from the body. Nested keys (such as type under metadata) are read by their
 * own name.
 */
function split(text: string): { head: Map<string, string>; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const head = new Map<string, string>();
  if (!m) return { head, body: text };
  for (const line of (m[1] as string).split('\n')) {
    const kv = /^\s*([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (kv?.[2]) head.set(kv[1] as string, unquote(kv[2]));
  }
  return { head, body: m[2] as string };
}

function unquote(v: string): string {
  if (/^".*"$/.test(v)) {
    try {
      return String(JSON.parse(v));
    } catch {}
  }
  return v.replace(/^'(.*)'$/, '$1');
}

function textOf(head: Map<string, string>, raw: string, file: string): NoteText {
  const body = raw.trim();
  const first = body.split('\n').find((l) => l.trim()) ?? '';
  const description = oneLine(head.get('description') ?? first.replace(/^[#\-*\s]+/, ''), 160);
  const title = oneLine(head.get('name') ?? head.get('title') ?? stem(file), 60);
  const type = TYPES.find((t) => t === head.get('type'));
  return { title, description, body, type };
}

/** Reads a note from the repository. */
export function parseNote(path: string, content: string): NoteFile {
  const { head, body } = split(content);
  return { ...textOf(head, body, path), enabled: head.get('enabled') !== 'false' };
}

/**
 * Reads a note written by the agent, in the format built into auto memory. The scope comes from the folder it is in;
 * outside the folders, notes in the built-in category user are personal and the rest are global.
 */
export function parseDraft(file: string, content: string): NoteText & { kind: NoteKind } {
  const { head, body } = split(content);
  const text = textOf(head, body, file);
  const folder = /^(personal|group|global)\//.exec(file)?.[1];
  if (folder === 'group' || folder === 'global') return { ...text, kind: folder };
  return { ...text, kind: folder || text.type === 'user' ? 'person' : 'global' };
}

/**
 * How a note is written to the repository. The lines under source are only for people to read; the service checks
 * authorship against its own records.
 */
export function renderNote(n: NoteFile, source: Record<string, string>): string {
  const head = [
    `name: ${JSON.stringify(n.title)}`,
    `description: ${JSON.stringify(n.description)}`,
    ...(n.type ? [`type: ${n.type}`] : []),
    `enabled: ${n.enabled}`,
    ...Object.entries(source).map(([k, v]) => `${k}: ${JSON.stringify(oneLine(v, 300))}`),
  ];
  return `---\n${head.join('\n')}\n---\n\n${n.body}\n`;
}

/** How a note is placed in a session: the auto memory format, with only the parts the agent needs. */
export function renderForSession(n: NoteText): string {
  const head = [
    `name: ${JSON.stringify(n.title)}`,
    `description: ${JSON.stringify(n.description)}`,
    ...(n.type ? ['metadata:', `  type: ${n.type}`] : []),
  ];
  return `---\n${head.join('\n')}\n---\n\n${n.body}\n`;
}
