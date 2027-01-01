// Reads a session's transcript for the admin console: what the agent received, what it said, which tools it called and
// what came back. The agent writes the transcript and can change it, so it is only for viewing: approvals, audit and
// usage are not taken from here (INV-05), and reading does not follow links (safe-fs.ts). How to understand a line is
// in each agent's *-record.ts; this file finds the files, joins tool results to their calls and handles subagent
// transcripts.
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Agent, AgentName, Own } from './agent.ts';
import { AGENTS } from './executor.ts';
import { type Kept, keptRecords } from './past.ts';
import type { RecordEntry, RecordPiece, ToolEntry } from './record-types.ts';
import { readRegular } from './safe-fs.ts';
import { sessionPaths } from './session-dir.ts';
import { checkTranscript, filesIn, locate, type Records, sealedId, sealedSize, transcriptsIn } from './transcript.ts';

/** Anything larger is not read: the whole file has to fit in memory, and the page could not be opened anyway. */
const MAX_BYTES = 64 * 1024 * 1024;
/** Subagents can start subagents; look at most this many levels deep. */
const MAX_DEPTH = 2;

export interface SessionRecord {
  /**
   * missing: no transcript; it never started or has been cleaned up. unreadable: some were too large or not regular
   * files and were not read.
   */
  state: 'ok' | 'missing' | 'unreadable';
  /** Earlier content differs from what the service noted at the end of each turn, so it cannot be trusted. */
  changed: boolean;
  entries: RecordEntry[];
}

export interface RecordOptions {
  dataDir: string;
  agent: AgentName;
  /** Only in direct mode. */
  direct?: Own | undefined;
}

interface Source {
  agent: Agent;
  records: Records;
  file: string;
}

/** The session to look at. */
export interface SessionRef {
  key: string;
  /** The session the agent uses now; missing if there has never been a turn. */
  sessionId: string | undefined;
  /** If given, also includes what earlier sessions of this chat left behind (past.ts). */
  threadKey?: string | undefined;
}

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

function entriesOf(agent: Agent, records: Records, file: string, text: string, depth = 0): RecordEntry[] {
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

/**
 * A session directory can have more than one: another is started when the earlier conversation cannot be continued, and
 * the agent may have been changed along the way.
 */
const everyIn = (config: string): Source[] =>
  Object.values(AGENTS).flatMap((a) => {
    const records = transcriptsIn(config, a);
    return filesIn(records).map((file) => ({ agent: a, records, file }));
  });

/**
 * In direct mode transcripts are in the directory of the login used, together with those of others, so only the current
 * one counts.
 */
function sources({ agent, direct }: RecordOptions, { config }: Kept, sessionId: string | undefined): Source[] {
  if (!direct) return everyIn(config);
  const records = transcriptsIn(direct.home ?? AGENTS[agent].ownConfig(), AGENTS[agent]);
  const file = sessionId && locate(records, sessionId);
  return file ? [{ agent: AGENTS[agent], records, file }] : [];
}

function changed(all: Source[], place: Kept, sessionId: string | undefined): boolean {
  const s = sessionId && all.find((x) => x.records.isFile(x.file, sessionId));
  return !!s && checkTranscript(s.records, place, sessionId as string) === 'changed';
}

/**
 * Only what the running turn has added, for a page that asks every few seconds: a long session has tens of megabytes
 * before that. A system prompt recorded again without a change shows here too, as there is nothing to compare it with.
 */
export function readRunning(o: RecordOptions, { key, sessionId }: SessionRef): RecordEntry[] {
  const now = sessionPaths(o.dataDir, key);
  const at = sources(o, now, sessionId).find((x) => sessionId && x.records.isFile(x.file, sessionId));
  if (!at || !sessionId) return [];
  const from = sealedSize(now, sessionId, at.file);
  const text = readRegular(join(at.records.root, at.file), MAX_BYTES, from);
  return text === undefined ? [] : entriesOf(at.agent, at.records, at.file, text);
}

export function readRecord(o: RecordOptions, { key, sessionId, threadKey }: SessionRef): SessionRecord {
  const now = sessionPaths(o.dataDir, key);
  const old = threadKey ? keptRecords(o.dataDir, threadKey) : [];
  const places = [
    { place: now as Kept, id: sessionId, all: sources(o, now, sessionId) },
    ...old.map((place) => ({ place, id: sealedId(place), all: everyIn(place.config) })),
  ];
  // Newest first: if the total is over the limit, the old ones are not read.
  const all = places.flatMap((x) => x.all);
  if (!all.length) return { state: 'missing', changed: false, entries: [] };
  let left = MAX_BYTES;
  const read = all.map(({ agent, records, file }) => {
    const text = readRegular(join(records.root, file), left);
    left -= text?.length ?? 0;
    return text === undefined ? undefined : entriesOf(agent, records, file, text);
  });
  return {
    state: read.includes(undefined) ? 'unreadable' : 'ok',
    changed: places.some((x) => changed(x.all, x.place, x.id)),
    entries: read
      .filter((e) => e?.length)
      .sort((a, b) => Date.parse(a?.[0]?.at ?? '') - Date.parse(b?.[0]?.at ?? ''))
      .flatMap((e) => e ?? []),
  };
}
