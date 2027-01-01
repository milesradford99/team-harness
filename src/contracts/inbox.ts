// Tasks that need a person (D-96): the session layer derives them from its records each time, without storing extra
// state or using a model; how the page shows them and recognizes people belongs to another module.
// Only channel-independent identities are used here, so any channel works. Every action goes through the same two
// entries that handle card clicks and messages, with no separate permissions.
import type { CardButton, CardFeedback, CardForm, CardPanel, Identity, ThreadRef } from './channel.ts';

/**
 * The first five need the person: approve is waiting for their approval; answer asked them something; failed did not
 * work out; review has a merge request from their task that is not merged yet; result has a result they have not marked
 * as seen.
 * The rest do not: working is in progress; queued is in the queue; colleague waits for someone else's approval;
 * watching waits for checks, a review or a time; later was put off by them; done is over.
 */
export type InboxKind =
  | 'approve'
  | 'answer'
  | 'failed'
  | 'review'
  | 'result'
  | 'working'
  | 'queued'
  | 'colleague'
  | 'watching'
  | 'later'
  | 'done'
  /**
   * Scheduled tasks (D-101): waiting for confirmation or paused automatically, they need the person; those running
   * normally or paused by the person are only listed under "Scheduled tasks".
   */
  | 'confirm'
  | 'halted'
  | 'scheduled'
  | 'resting';

export interface InboxItem {
  /**
   * `reply:<id>` is their task, `card:<card id>` is waiting for their approval, `schedule:<id>` is their scheduled
   * task.
   */
  id: string;
  kind: InboxKind;
  title: string;
  /** One sentence: the question, the conclusion, or what it is waiting for. */
  line: string;
  /** Which group or private chat. */
  place: string;
  /** When it last changed (ms). */
  at: number;
  /**
   * The state this describes. Returned when marking as seen or putting off: it does not count if there has been an
   * update since.
   */
  basis: number;
  /** What can be clicked now. */
  buttons: CardButton[];
  /** A link back to the chat; missing if the channel cannot do that. */
  link?: string;
  /** There is a new result since they last looked. */
  again?: true;
  /** For those put off: what kind it was, and when it comes back (ms); 0 means when there is progress. */
  from?: InboxKind;
  until?: number;
  /** In a group that can read sensitive repositories: only the name and the link are given (INV-04). */
  guarded?: true;
  /** They pinned this thread (D-98). */
  pinned?: true;
  /** Scheduled tasks: how often, and when next (ms). */
  often?: string;
  next?: number;
}

/** One run of a scheduled task; those that can be opened have an id. */
export interface InboxRun {
  id?: string;
  kind: 'ok' | 'bad' | 'busy' | 'off';
  line: string;
  /** The planned time (ms). */
  at: number;
}

/** A place where a new task can start: their private chat with the bot, or the main chat of a group (D-98). */
export interface InboxRoom {
  thread: ThreadRef;
  name: string;
}

export interface InboxDetail extends InboxItem {
  /** What was asked, in their own words, oldest first. */
  words: { name: string; text: string; own: boolean }[];
  /** Markdown written by the agent. */
  answer: string;
  lines: string[];
  panels: CardPanel[];
  form?: CardForm;
  change?: { label: string; url: string };
  /** Whether they can go on with it. */
  open: boolean;
  /** The latest runs of a scheduled task, newest first. */
  runs?: InboxRun[];
}

/** op identifies this action, so repeats count once; basis is the state they were looking at. */
export interface InboxOp {
  op: string;
  basis: number;
  /** What was chosen in a form, see CardClick. */
  picked?: Record<string, string[]>;
  typed?: Record<string, string>;
}

export interface Inbox {
  /**
   * hidden: how many are not listed because their group cannot be used now, the person has left it, or it cannot be
   * looked up.
   */
  list(who: Identity): Promise<{ items: InboxItem[]; hidden: number }>;
  /** undefined for anything that is not theirs or cannot be viewed now. */
  open(who: Identity, id: string): Promise<InboxDetail | undefined>;
  /** Searches all their tasks by name, wording, answer and group, however old, newest first (D-98). */
  search(who: Identity, text: string): Promise<InboxItem[]>;
  /**
   * The groups where they can start a new task: those where they have addressed the bot in the main chat and that can
   * still be used.
   */
  rooms(who: Identity): Promise<InboxRoom[]>;
  /**
   * Clicks a button: it must be one this item has now. Also seen and unseen (mark as seen, undo), later:<ms> (put off,
   * 0 until there is progress), now (stop waiting),
   * pin and unpin.
   */
  press(who: Identity, id: string, button: string, o: InboxOp): Promise<CardFeedback>;
  /** Goes on with it. The words are also posted to the original thread, where others can see them. */
  say(who: Identity, id: string, text: string, op: string): Promise<CardFeedback>;
  /** A new task: says this in room, which is their private chat with the bot or a group given by rooms. */
  ask(who: Identity, room: ThreadRef, text: string, op: string): Promise<CardFeedback>;
}

/**
 * What the session layer needs from the web page (implemented by task-page): asking for a sign-in link in a private
 * chat, and signing out.
 */
export interface TaskPageDesk {
  /** Sends them a one-time sign-in link in room. */
  invite(who: Identity, room: ThreadRef): Promise<void>;
  /** Signs out all their devices and returns how many there were. */
  leave(who: Identity): number;
}
