// Reads a session's transcript for the admin console: what the agent received, what it said, which tools it called and
// what came back. The agent writes the transcript and can change it, so it is only for viewing: approvals, audit and
// usage are not taken from here (INV-05), and reading does not follow links (safe-fs.ts). How to understand a line is
// in each agent's *-record.ts, and how lines become entries in record-entries.ts; this file finds the files.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, AgentName, Own } from './agent.ts';
import { AGENTS } from './executor.ts';
import { type Kept, keptRecords } from './past.ts';
import { entriesOf, MAX_BYTES } from './record-entries.ts';
import type { RecordEntry } from './record-types.ts';
import { readRegular } from './safe-fs.ts';
import { sessionPaths } from './session-dir.ts';
import { checkTranscript, filesIn, locate, type Records, sealedId, sealedSize, transcriptsIn } from './transcript.ts';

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
  /**
   * Conversations of this thread that were replaced by a new one (D-130), and the directories of all accounts they may
   * be in. Only needed in direct mode.
   */
  earlier?: { ids: string[]; homes: string[] } | undefined;
  /** If given, also includes what earlier sessions of this chat left behind (past.ts). */
  threadKey?: string | undefined;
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
 * In direct mode transcripts are in the directory of the login used, together with those of others, so only the ones
 * of this session count. After a switch of accounts there can be an older, shorter copy, so the longest is taken.
 */
function sources({ agent, direct }: RecordOptions, { config }: Kept, ref: SessionRef): Source[] {
  if (!direct) return everyIn(config);
  const own = direct.home ?? AGENTS[agent].ownConfig();
  const find = (id: string, homes: string[]) =>
    homes
      .map((home) => transcriptsIn(home, AGENTS[agent]))
      .flatMap((records) => {
        const file = locate(records, id);
        return file ? [{ agent: AGENTS[agent], records, file }] : [];
      })
      .sort((a, b) => sizeOf(b) - sizeOf(a))
      .slice(0, 1);
  const { ids = [], homes = [] } = ref.earlier ?? {};
  return [
    ...(ref.sessionId ? find(ref.sessionId, [own]) : []),
    ...ids.filter((id) => id !== ref.sessionId).flatMap((id) => find(id, [own, ...homes])),
  ];
}

const sizeOf = ({ records, file }: Source) => statSync(join(records.root, file), { throwIfNoEntry: false })?.size ?? 0;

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
  const at = sources(o, now, { key, sessionId }).find((x) => sessionId && x.records.isFile(x.file, sessionId));
  if (!at || !sessionId) return [];
  const from = sealedSize(now, sessionId, at.file);
  const text = readRegular(join(at.records.root, at.file), MAX_BYTES, from);
  return text === undefined ? [] : entriesOf(at.agent, at.records, at.file, text);
}

export function readRecord(o: RecordOptions, ref: SessionRef): SessionRecord {
  const { key, sessionId, threadKey } = ref;
  const now = sessionPaths(o.dataDir, key);
  const old = threadKey ? keptRecords(o.dataDir, threadKey) : [];
  const places = [
    { place: now as Kept, id: sessionId, all: sources(o, now, ref) },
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
