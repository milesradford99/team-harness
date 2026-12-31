// Where a scheduled task runs now and which bot runs it: everything that needs the place, the bot or the group
// key asks here, so they all agree.
import type { ThreadRef } from '../contracts/index.ts';
import type { Schedule } from './schedule-store.ts';

type Placed = Pick<Schedule, 'home' | 'movedTo' | 'runBot' | 'dm'>;

/** The bot that runs it; undefined means the first bot. Old records without runBot fall back to home.bot. */
export const scheduleBot = (s: Pick<Schedule, 'home' | 'runBot'>): string | undefined =>
  s.runBot === undefined ? s.home.bot : (s.runBot ?? undefined);

/** Whether it now runs in a private chat: after moving to the team group it is a group, no longer private. */
export const isPrivateDest = (s: Pick<Schedule, 'home' | 'movedTo'>): boolean => !s.movedTo && !!s.home.private;

/**
 * The chat it really runs in (main chat): the team group after a move; the new private chat if it was not moved but got
 * another bot; otherwise the original chat.
 */
export function scheduleDest(s: Placed): ThreadRef {
  const bot = scheduleBot(s);
  const its = bot ? { bot } : {};
  if (s.movedTo) return { space: s.movedTo, thread: '', ...its };
  if (s.home.private && s.dm && s.dm.bot === bot) return { space: s.dm.space, thread: '', private: true, ...its };
  return { space: s.home.space, thread: '', ...(s.home.private ? { private: true } : {}), ...its };
}

/** The group key of that chat in the access table: access, sensitivity and visibility all go by it. */
export const scheduleGroup = (s: Placed, group: (thread: ThreadRef) => string): string => group(scheduleDest(s));
