// A few sentences appended to the system prompt, and the note index. What to record, how to write it and how to use it
// are left to Claude Code's built-in auto memory; we do not write our own version (D-59).
// The built-in prompt assumes it serves one person. This only adds what it does not know: the memory is shared by the
// whole team and has three scopes.
import type { SessionNote } from '../contracts/index.ts';
import { parseDraft, stem } from './format.ts';
import { credit, type Note } from './shelf.ts';

export const GUIDE = `You serve the whole team in a group, and different people may speak in the same thread. Your auto memory is synced to a git repository shared by the team, so keep secrets and personal data out of it. Each memory covers one thing in a file of at most 16 KB; larger files are not saved. Write it in the language of the person it comes from.
The memory directory has three folders: \`personal/\` for the habits and preferences of the person speaking now, which only apply to them; \`group/\` for agreements that concern only this group; and \`global/\` for everything else, such as business knowledge and experience, which the whole team reads.`;

/** Claude Code only loads the first 200 lines or 25 KB of the index; leave some margin. */
const MAX_LINES = 180;
const MAX_BYTES = 20 * 1024;

const FOLDERS = { person: 'personal', group: 'group', global: 'global' } as const;

export const sessionFile = (n: Note) => `${FOLDERS[n.kind]}/n${n.id}-${stem(n.path)}.md`;

/**
 * The index, MEMORY.md: personal notes first, then this group, then global, newest first within each. If some do not
 * fit, it says how many; the files are still there and can be searched.
 */
export function renderIndex(notes: SessionNote[], find: (id: number) => Note | undefined): string {
  const lines: string[] = [];
  let bytes = 0;
  const layers = Object.values(FOLDERS).map((dir) => notes.filter((n) => n.file.startsWith(`${dir}/`)).reverse());
  const listed = layers.flat().flatMap((s) => {
    const n = s.id === undefined ? undefined : find(s.id);
    return n ? [{ s, n }] : [];
  });
  for (const { s, n } of listed) {
    const { title, description } = parseDraft(s.file, s.content);
    const line = `- [${title.replace(/[[\]]/g, '')}](${s.file}) — ${description} (${credit(n)})`;
    bytes += Buffer.byteLength(line) + 1;
    if (lines.length >= MAX_LINES || bytes > MAX_BYTES) break;
    lines.push(line);
  }
  const left = listed.length - lines.length;
  if (left)
    lines.push(
      `- ${left} older notes are not listed. Their files are in the folders; search them by keyword if needed.`,
    );
  return lines.length ? `${lines.join('\n')}\n` : '(No notes yet)\n';
}
