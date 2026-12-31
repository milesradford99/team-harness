// The two things asked from the service separately: searching all tasks, and which groups a new task can go to (D-98).
// Only that small part is replaced when they arrive, without disturbing someone who is typing.
import type { InboxItem } from '../../contracts/index.ts';
import type { Room } from '../protocol.ts';
import { call } from './api.ts';
import { results } from './list.ts';
import { $ } from './screen.ts';
import { roomsPart } from './sheet.ts';
import { S } from './state.ts';
import { headPart, rowsPart } from './wide.ts';

export async function loadRooms() {
  S.rooms = await call<Room[]>({ do: 'rooms' }).catch(() => S.rooms);
  if (!S.rooms.some((r) => r.id === S.room)) S.room = '';
  const at = $('#rooms');
  if (at) at.innerHTML = roomsPart();
}

const SEARCH_MS = 300;
let asking = 0;
/** Lists what is already there right away, then asks the service for earlier ones. */
export function search(text: string) {
  S.query = text;
  const show = () => {
    const [into, head] = [$('#results'), $('#head')];
    if (into) into.innerHTML = S.wide ? rowsPart() : results();
    if (head) head.innerHTML = headPart();
  };
  show();
  clearTimeout(asking);
  const words = text.trim().toLowerCase();
  if (!words) return;
  asking = setTimeout(async () => {
    const found = await call<InboxItem[]>({ do: 'search', text: words }).catch(() => undefined);
    if (!found || S.query.trim().toLowerCase() !== words) return;
    S.found = { words, items: found };
    show();
  }, SEARCH_MS) as unknown as number;
}
