// The note shelf: files in the repository matched with the service's records. It is also the only way to change notes
// (pushed to the repository first, recorded only once that succeeds).
import type { HarnessRepo, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { type NoteFile, type NoteKind, type Place, parseNote, pathOf, placeOf, renderNote, sha } from './format.ts';
import type { NoteRecord, Records } from './records.ts';

export interface Note extends NoteFile, NoteRecord, Place {}

/** One change to write to the repository. Without an id it is a new note. */
export interface Change {
  id?: number;
  place: Place;
  /** The file name in the session, used to name a new note. */
  file: string;
  note: NoteFile;
  record: Pick<NoteRecord, 'author' | 'revisedBy' | 'origin' | 'question' | 'touched' | 'approved'>;
}

const nameOf = (i: Identity | undefined) => i?.name ?? tr`unknown origin`;

export class Shelf {
  readonly #records: Records;
  readonly #repo: HarnessRepo;
  #notes: Note[] = [];
  #loaded = false;
  /**
   * Matching records and writing to the repository happen one at a time: numbers are computed before writing, so
   * concurrent writes would collide.
   */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(repo: HarnessRepo, records: Records) {
    this.#repo = repo;
    this.#records = records;
  }

  #serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(f, f);
    this.#queue = next.catch(() => {});
    return next;
  }

  /**
   * Fetches the latest from the remote and matches again. If that fails, uses the previous local copy and returns the
   * reason.
   */
  async refresh(): Promise<string | undefined> {
    return this.#serial(async () => {
      const problem = await this.#repo.refresh();
      await this.#sync();
      return problem;
    });
  }

  /** All notes, including disabled ones. */
  async all(): Promise<Note[]> {
    if (!this.#loaded) await this.#serial(() => this.#sync());
    return this.#notes;
  }

  async get(id: number): Promise<Note | undefined> {
    return (await this.all()).find((n) => n.id === id);
  }

  /** The synchronous version: only looks at what was already fetched. */
  peek(id: number): Note | undefined {
    return this.#notes.find((n) => n.id === id);
  }

  async #sync() {
    const files = await this.#repo.notes();
    const known = new Map(this.#records.all().map((r) => [r.path, r]));
    const out: Note[] = [];
    for (const f of files) {
      const place = placeOf(f.path);
      if (!place) continue;
      const hash = sha(f.content);
      let r = known.get(f.path);
      if (!r) {
        // Added directly to the repository: no known origin, so disabled by default.
        r = {
          id: this.#records.nextId(),
          path: f.path,
          author: undefined,
          revisedBy: undefined,
          origin: undefined,
          question: undefined,
          hash,
          touched: false,
          approved: false,
        };
        this.#records.put(r);
      } else if (r.hash !== hash) {
        r = { ...r, hash, touched: true };
        this.#records.put(r);
      }
      const file = parseNote(f.path, f.content);
      out.push({ ...file, ...r, ...place, enabled: file.enabled && r.approved });
    }
    this.#notes = out.sort((a, b) => a.id - b.id);
    this.#loaded = true;
  }

  /**
   * Writes everything to the repository in one commit. If the push fails it throws and records nothing. Returns the
   * number of each change.
   */
  write(changes: Change[], by: Identity, message: string): Promise<number[]> {
    return this.#serial(() => this.#write(changes, by, message));
  }

  async #write(changes: Change[], by: Identity, message: string): Promise<number[]> {
    let next = this.#records.nextId();
    const planned = changes.map((c) => {
      const id = c.id ?? next++;
      const old = c.id === undefined ? undefined : this.peek(c.id);
      // Changing scope just means another folder; the number and origin stay with the note.
      const moved = !old || old.kind !== c.place.kind || old.owner !== c.place.owner;
      const path = moved ? pathOf(c.place, id, old?.path ?? c.file) : old.path;
      // The original question is not written to the repository: it is the full prompt sent to the agent, with chat
      // history and other tasks, and the whole team could read it. Comparisons use our own copy.
      const source: Record<string, string> = { taught_by: nameOf(c.record.author) };
      if (c.record.revisedBy) source.revised_by = c.record.revisedBy.name;
      if (c.record.origin) source.from_group = c.record.origin;
      const content = renderNote(c.note, source);
      const gone = old && moved ? [{ path: old.path, content: undefined }] : [];
      return { id, files: [...gone, { path, content }], record: { ...c.record, id, path, hash: sha(content) } };
    });
    await this.#repo.commitNotes(
      planned.flatMap((p) => p.files),
      message,
      by,
    );
    for (const p of planned) this.#records.put(p.record);
    await this.#sync();
    return planned.map((p) => p.id);
  }

  /** Only switches a note on or off, or changes its scope. */
  async patch(n: Note, by: Identity, patch: { enabled?: boolean; approved?: boolean; place?: Place }, message: string) {
    await this.write([changed(n, patch)], by, message);
  }
}

/** The content stays the same; only the switch or location changes. */
export function changed(n: Note, patch: { enabled?: boolean; approved?: boolean; place?: Place }): Change {
  const { title, description, body, type, author, revisedBy, origin, question, touched } = n;
  const { enabled = n.enabled, approved = n.approved, place = { kind: n.kind, owner: n.owner } } = patch;
  const note = { title, description, body, type, enabled };
  return {
    id: n.id,
    place,
    file: n.path,
    note,
    record: { author, revisedBy, origin, question, touched, approved },
  };
}

/**
 * What a group can see: global notes and its own, including disabled ones. Personal notes are checked separately by
 * person.
 */
export const openTo = (n: Note, scopeSlug: string) =>
  n.kind === 'global' || (n.kind === 'group' && n.owner === scopeSlug);

export const KIND_NAMES: Record<NoteKind, string> = { global: tr`global`, group: tr`this group`, person: tr`personal` };

/**
 * "taught by dev-dan; edited by pm-bob; edited in the repository". Something the agent summarized on its own was not
 * taught by anyone, so it only says whose thread it came from.
 */
export function credit(n: Note): string {
  const from =
    n.author && (n.type === 'feedback' ? tr`taught by ${n.author.name}` : tr`from ${n.author.name}'s thread`);
  const parts = [from ?? tr`unknown origin`];
  if (n.revisedBy && n.revisedBy.id !== n.author?.id) parts.push(tr`edited by ${n.revisedBy.name}`);
  if (n.touched) parts.push(tr`edited in the repository`);
  return parts.join(tr`; `);
}
