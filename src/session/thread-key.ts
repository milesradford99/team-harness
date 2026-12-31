// How a conversation is numbered: the channel, group, thread and bot form a key, and the session id is derived from it.
import { createHash } from 'node:crypto';
import type { ThreadRef } from '../contracts/index.ts';

/**
 * In one thread every bot has its own conversation (INV-19). The first bot's is written as it was when there was only
 * one, so old threads keep working.
 */
export function threadKeyOf(channel: string, t: ThreadRef): string {
  return JSON.stringify([channel, t.space, t.thread, ...(t.bot ? [t.bot] : [])]);
}

/**
 * The keys of all bots for the same place (same channel, group and thread) lie in [from, to), for SQL:
 * they begin the same, followed by `]` or `,`, both of which sort before `~`.
 */
export function placeRange(threadKey: string): [from: string, to: string] {
  const from = JSON.stringify((JSON.parse(threadKey) as string[]).slice(0, 3)).slice(0, -1);
  return [from, `${from}~`];
}

/** Whether it is the same place; the bot may differ. */
export const samePlace = (a: string, b: string): boolean => placeRange(a)[0] === placeRange(b)[0];

/** Which bot this conversation belongs to; missing for the first one. */
export const botOfKey = (threadKey: string): string | undefined => (JSON.parse(threadKey) as string[])[3];

/** The session id: a stable hash of the thread, used for names of directories and locks. */
export function sessionKeyOf(threadKey: string): string {
  return createHash('sha256').update(threadKey).digest('hex').slice(0, 12);
}
