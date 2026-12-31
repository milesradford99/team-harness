// The contract for notes (memory and session, D-52, D-59). Notes are the basic unit the team builds together: one file
// each, switched and compared individually.
// The service fills in origin and author from who started the turn, never from files written by the agent.
import type { CardPanel, Identity } from './channel.ts';
import type { TextFile, Workspace } from './harness.ts';

/**
 * A file in the notes directory of a session: which note it belongs to (none if not taken in yet), and the content the
 * service last saw.
 */
export interface SessionNote {
  file: string;
  id?: number;
  content: string;
  /** This version was too large and not taken in, which has been said in the thread. */
  refused?: boolean;
}

/** Opening a thread: what goes into the session, and the initial state of the notes directory. */
export interface OpenedSession {
  workspace: Workspace;
  notes: SessionNote[];
  /** The Harness repository could not be reached and the previous copy was used: the technical reason, for the log. */
  problem?: string;
}

/** Takes in notes after a turn. */
export interface Harvest {
  /** The group (`channel:space`). */
  scope: string;
  /** This is a private chat: there is no group, and notes written to `group/` become global (D-69). */
  private?: boolean;
  /** The requester of this turn, that is, who taught it. */
  by: Identity;
  /** The original question of the thread (what was sent to the agent in its first turn), run again for comparisons. */
  question: string;
  before: SessionNote[];
  /** The files in the notes directory at the end of this turn. */
  files: TextFile[];
  /**
   * Every name in the notes directory, including files not read because they are too large, for example: only what is
   * missing here was deleted, and what is here but not in files must be reported as not taken in.
   */
  names: string[];
}

export interface Harvested {
  /**
   * The state of the notes directory afterwards; what could not be taken in stays as it was and is tried again next
   * turn.
   */
  notes: SessionNote[];
  /**
   * To be announced in the thread: what was noted and who can use it, with buttons to undo. Button values are
   * `note:<action>:<id>`.
   */
  news: CardPanel[];
  /** The technical reason why something was not saved, for the log. */
  problem?: string;
}

export type ComparisonSide = Pick<OpenedSession, 'workspace' | 'notes'>;

/** The two contents to compare with and without a note, identical except for that note. */
export interface Comparison {
  title: string;
  question: string;
  /** The file name of this note in the session. */
  file: string;
  without: ComparisonSide;
  with: ComparisonSide;
}

export interface NoteBook {
  open(scope: string): Promise<OpenedSession>;
  /** This person's own notes, which replace `personal/` in the notes directory when the speaker changes. */
  personal(who: Identity): Promise<SessionNote[]>;
  /** The content of the index MEMORY.md. */
  index(notes: SessionNote[]): Promise<string>;
  /**
   * The credits at the end of a card: which notes were used and who taught them. Taken from the service's own records.
   */
  signature(ids: number[]): string | undefined;
  harvest(h: Harvest): Promise<Harvested>;
  /**
   * Commands that can be answered at once, such as listing notes, showing one, switching it, or changing its scope;
   * undefined for unknown ones.
   */
  command(text: string, scope: string, by: Identity): Promise<string | undefined>;
  /** Someone clicked a button in news. If ok is false nothing changed, and text says why. */
  press(action: string, id: number, scope: string, by: Identity): Promise<{ ok: boolean; text: string }>;
  /**
   * Prepares a comparison; returns an explanation if this group cannot see the note or its original question is
   * missing. Both contents are put together for the group that asked.
   */
  compare(id: number, scope: string): Promise<Comparison | string>;
  /**
   * Records the result of a comparison, attached when the note becomes a team rule. Changing the note voids earlier
   * results.
   */
  saveComparison(id: number, text: string): void;
  comparison(id: number, scope: string): Promise<string | undefined>;
  /** The words that ask the agent to turn this note into a team rule; undefined if this group cannot see the note. */
  rulePrompt(id: number, scope: string, by: Identity, comparison: string): Promise<string | undefined>;
}
