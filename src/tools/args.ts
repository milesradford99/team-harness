// The arguments in `th <tool> <action> --param value`: types are checked against the manifest, and anything
// unrecognized is an error, never guessed.
import { basename } from 'node:path';
import type { AttachedFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { markOf, placeOf } from './attached.ts';
import type { Action, Param } from './manifest.ts';

/**
 * The limit for all arguments together, which also makes sure each can be given to the program as an environment
 * variable.
 */
const MAX_INPUT = 100 * 1024;

export type Input = Record<string, string | number | boolean | object>;
export interface Args {
  input: Input;
  /** The text as written, for showing, recording and computing the digest. */
  shown: Record<string, string>;
  /** Parameters of type file → the files passed along; path is where each is in the tool process. */
  files?: Record<string, AttachedFile>;
}

function readValue(name: string, p: Param, text: string): Input[string] {
  const bad = (what: string) => new Error(`--${name} ${what}`);
  if (p.options && !p.options.includes(text)) throw bad(tr`must be one of: ${p.options.join(tr`, `)}`);
  if (p.type === 'number') {
    if (!text.trim() || !Number.isFinite(Number(text))) throw bad(tr`must be a number`);
    return Number(text);
  }
  if (p.type === 'boolean') {
    if (text !== 'true' && text !== 'false') throw bad(tr`must be true or false`);
    return text === 'true';
  }
  if (p.type !== 'json') return text;
  try {
    return JSON.parse(text) as object;
  } catch {
    throw bad(tr`must be valid JSON`);
  }
}

/**
 * One directory per file parameter, so names clash neither with program files nor with other parameters; the extension
 * stays, since programs tell the format by it.
 */
function takeFiles(a: Action, shown: Record<string, string>, sent: AttachedFile[]): Record<string, AttachedFile> {
  const files: Record<string, AttachedFile> = {};
  for (const [k, v] of Object.entries(shown)) {
    if (a.input[k]?.type !== 'file') continue;
    const f = sent.find((x) => x.path === placeOf(v));
    if (!f) throw new Error(tr`--${k} must be a file in the workspace; use a relative path, and not a hidden file`);
    files[k] = { path: `th-files/${k}/${basename(f.path)}`, content: f.content };
    shown[k] = tr`${f.path}, ${markOf(f)}`;
  }
  return files;
}

export function parseArgs(a: Action, words: string[], sent: AttachedFile[] = []): Args {
  const shown: Record<string, string> = {};
  for (let i = 0; i < words.length; i++) {
    const m = /^--([^=]+)(?:=([\s\S]*))?$/.exec(words[i] as string);
    const [name, inline] = [m?.[1], m?.[2]];
    const p = name === undefined || !Object.hasOwn(a.input, name) ? undefined : a.input[name];
    if (!p || name === undefined) throw new Error(tr`${(words[i] as string).slice(0, 100)} is not recognized`);
    if (name in shown) throw new Error(tr`--${name} is given twice`);
    const next = words[i + 1];
    // Switches may leave out the value.
    if (inline !== undefined) shown[name] = inline;
    else if (p.type === 'boolean' && (next === undefined || next.startsWith('--'))) shown[name] = 'true';
    else if (next === undefined) throw new Error(tr`--${name} has no value`);
    else {
      shown[name] = next;
      i++;
    }
  }
  const lacks = Object.entries(a.input).filter(([k, p]) => !p.optional && !(k in shown));
  if (lacks.length) throw new Error(tr`Missing parameters: ${lacks.map(([k]) => `--${k}`).join(tr`, `)}`);
  const size = Object.values(shown).reduce((n, v) => n + Buffer.byteLength(v), 0);
  if (size > MAX_INPUT)
    throw new Error(
      tr`The arguments are ${size} bytes in total and the limit is ${MAX_INPUT} bytes; split them into several runs`,
    );
  const files = takeFiles(a, shown, sent);
  const input = Object.entries(shown).map(
    ([k, v]) => [k, files[k]?.path ?? readValue(k, a.input[k] as Param, v)] as const,
  );
  return { input: Object.fromEntries(input), shown, files };
}
