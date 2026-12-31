// Approval cards say where they come from (D-88): approvers handle them in a private chat, where requests from several
// groups and bots arrive in one window.
import type { AccessDesk, Card, ChannelAdapter, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';

/** The one way to write a group; private chats are written differently, as they can read different things (D-69). */
export const groupOf = (channel: string, t: ThreadRef) => `${channel}:${t.private ? 'dm:' : ''}${t.space}`;

const MAX_TASK = 60;

/** For the task, the first line of the original words. */
function task(said: string): string {
  const line =
    said
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  return line.length > MAX_TASK ? `${line.slice(0, MAX_TASK)}…` : line;
}

/** Puts which group, which bot, and whose words caused it at the top of the card. said: the requester's own words. */
export function withOrigin(
  o: { desk: AccessDesk; channel: ChannelAdapter },
  card: Card,
  thread: ThreadRef,
  said: string,
): Card {
  const bot = o.channel.botName?.(thread.bot);
  const place = tr`From: ${o.desk.placeOf(groupOf(o.channel.name, thread))}${bot ? tr`, bot "${bot}"` : ''}`;
  const about = task(said);
  return { ...card, lines: [place, ...(about ? [tr`Task: ${about}`] : []), ...card.lines] };
}
