// Workspace files passed along with a command (D-79): `th` in the sandbox reads and sends their content, and the tool
// process gets that copy without touching the agent's directory.
// So it can only pass what the agent itself can read; approvals are bound to the content, and a file changed after
// approval needs a new request (INV-08, INV-17).
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { AttachedFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The limit for all files of one call together; the script in the sandbox checks it first. */
export const MAX_ATTACHED = 20 * 1024 * 1024;
/** How many characters of all files together the approval request shows at most. */
const MAX_PREVIEW = 4000;

/**
 * A relative path in the workspace. Hidden files are not accepted: some command lines would take them for their own
 * settings.
 */
export function placeOf(path: string): string | undefined {
  const at = posix.normalize(path);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this must block
  const odd = posix.isAbsolute(at) || at.endsWith('/') || /(?:^|\/)\.|[\x00-\x1f\\]/.test(at);
  return odd || at.length > 300 ? undefined : at;
}

/** Names and contents (Base64) take turns. */
export function readAttached(parts: string[]): AttachedFile[] {
  const files = new Map<string, AttachedFile>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const path = placeOf(parts[i] as string);
    if (path !== undefined) files.set(path, { path, content: Buffer.from(parts[i + 1] as string, 'base64') });
  }
  const size = [...files.values()].reduce((n, f) => n + f.content.length, 0);
  if (size > MAX_ATTACHED)
    throw new Error(tr`The files in the command are larger than ${sizeText(MAX_ATTACHED)} in total`);
  return [...files.values()];
}

const sizeText = (n: number) =>
  n < 1024 ? tr`${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

const textOf = (content: Uint8Array): string | undefined => {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(content);
    return s.includes('\0') ? undefined : s;
  } catch {
    return undefined;
  }
};

/** Size and digest, for the records; it changes with the content. */
export const markOf = ({ content }: AttachedFile) =>
  tr`${sizeText(content.length)}, SHA-256 ${createHash('sha256').update(content).digest('hex')}`;

/** Shown on the approval request: size, digest and content; share is how many files divide the space. */
export function previewOf(f: AttachedFile, share = 1): string {
  const max = Math.floor(MAX_PREVIEW / share);
  const text = textOf(f.content);
  if (text === undefined) return tr`${markOf(f)}. Not a text file, so the content cannot be shown`;
  return text.length > max
    ? tr`${markOf(f)}. The content is long, and only the beginning is shown\n${text.slice(0, max)}…`
    : `${markOf(f)}\n${text.trimEnd()}`;
}
