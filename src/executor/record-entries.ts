// Turns the text of one transcript into entries: joins tool results to their calls and reads the transcripts of
// subagents. Shared by the admin console (record.ts) and by looking things up in an earlier conversation (D-130).
// Reading does not follow links (safe-fs.ts).
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PastEntry } from '../contracts/index.ts';
import type { Agent } from './agent.ts';
import type { RecordEntry, RecordPiece, ToolEntry } from './record-types.ts';
import { readRegular } from './safe-fs.ts';
import { locate, type Records } from './transcript.ts';

/** Anything larger is not read: the whole file has to fit in memory, and the page could not be opened anyway. */
export const MAX_BYTES = 64 * 1024 * 1024;
/** Subagents can start subagents; look at most this many levels deep. */
const MAX_DEPTH = 2;

/**
 * The last line may be only half written, so skip it; the same if a line is not as expected, since that must not keep
 * the whole page from opening.
 */
function pieces({ transcripts }: Agent, text: string): RecordPiece[] {
  return text.split('\n').flatMap((line) => {
    if (!line) return [];
    try {
      return transcripts.read(JSON.parse(line));
    } catch {
      return [];
    }
  });
}

/** Every level from base down is a real directory. */
function plainDirs(base: string, rel: string): boolean {
  let at = base;
  for (const part of rel.split('/')) {
    at = join(at, part);
    if (!lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  return true;
}

function childEntries(agent: Agent, records: Records, file: string, id: string, depth: number): RecordEntry[] {
  const child = /^[\w-]{1,100}$/.test(id) ? agent.transcripts.child?.(file, id) : undefined;
  if (!child || depth >= MAX_DEPTH || !plainDirs(records.root, dirname(child))) return [];
  const text = readRegular(join(records.root, child), MAX_BYTES);
  return text === undefined ? [] : entriesOf(agent, records, file, text, depth + 1);
}

/**
 * Not shown: content of subagents mixed into the main transcript (they have their own), and the system prompt when it
 * is recorded again every turn without a change.
 */
function repeated(p: RecordEntry, depth: number, known: Map<string, string>): boolean {
  if (p.inner && depth === 0) return true;
  if (p.kind !== 'background') return false;
  const same = known.get(p.title) === p.text;
  known.set(p.title, p.text);
  return same;
}

export function entriesOf(agent: Agent, records: Records, file: string, text: string, depth = 0): RecordEntry[] {
  const out: RecordEntry[] = [];
  const calls = new Map<string, ToolEntry>();
  const known = new Map<string, string>();
  for (const p of pieces(agent, text)) {
    if (p.kind !== 'result') {
      if (repeated(p, depth, known)) continue;
      out.push(p);
      if (p.kind === 'tool') calls.set(p.id, p);
      continue;
    }
    const call = calls.get(p.id);
    if (!call) continue;
    call.result = { at: p.at, text: p.text, error: p.error };
    if (p.child) call.inside = childEntries(agent, records, file, p.child, depth);
  }
  return out;
}

/** What someone looking things up needs: thoughts, system prompts and rules are left out. */
function plain(e: RecordEntry): PastEntry[] {
  const at = Date.parse(e.at);
  if (e.kind === 'thought' || e.kind === 'background') return [];
  if (e.kind !== 'tool') return [{ at, kind: e.kind, text: e.text }];
  const text = `${e.name} ${JSON.stringify(e.input)}\n${e.result?.text ?? '(no result)'}`;
  return [{ at, kind: 'tool', text }, ...(e.inside ?? []).flatMap(plain)];
}

/** The entries of one conversation, oldest first; empty if its transcript is gone or cannot be read. */
export function pastEntries(agent: Agent, records: Records, sessionId: string): PastEntry[] {
  const file = locate(records, sessionId);
  const text = file && readRegular(join(records.root, file), MAX_BYTES);
  return text ? entriesOf(agent, records, file, text).flatMap(plain) : [];
}
