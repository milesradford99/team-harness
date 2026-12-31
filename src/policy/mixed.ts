// When sandboxed and direct bots are in use together (D-88), decides which set of rules handles each thing: for groups
// and people it depends on the bot, for a turn it depends on which bot started it.
// Anything that cannot be recognized follows the sandbox rules, which are stricter.
import type { AccessDesk, Authorizer } from '../contracts/index.ts';
import { type AccessOptions, createAccess } from './desk.ts';
import { createDirectDesk } from './direct.ts';

export interface DeskOptions extends AccessOptions {
  /** Whether this bot is in direct mode; the first bot has no id. */
  direct: (bot: string | undefined) => boolean;
}

type Desk = AccessDesk & Authorizer;

export function createDesk({ direct, ...o }: DeskOptions): Desk {
  const box: Desk = createAccess(o);
  const own: Desk = createDirectDesk(o);
  /** Turns currently run by direct bots. They all stop when the service exits, so this is not stored. */
  const turns = new Set<number>();
  const by = (bot: string | undefined): Desk => (direct(bot) ? own : box);
  const during = (turnId: number): Desk => (turns.has(turnId) ? own : box);
  return {
    jobs: {
      needs: (q) => by(q.bot).jobs.needs(q),
      // Both sets of rules use the same table for who was granted what.
      grant: box.jobs.grant,
      revoke: box.jobs.revoke,
      caution: (bot) => by(bot).jobs.caution(bot),
      admins: box.jobs.admins,
    },
    room: (group, space, who, bot) => by(bot).room(group, space, who, bot),
    privateRoom: (chat, who, look, bot) => by(bot).privateRoom(chat, who, look, bot),
    beginTurn(t) {
      if (direct(t.bot)) turns.add(t.turnId);
      return by(t.bot).beginTurn(t);
    },
    endTurn(turnId) {
      during(turnId).endTurn(turnId);
      turns.delete(turnId);
    },
    authorize: (req) => during(req.turnId).authorize(req),
    grounds: (req, ...rest) => during(req.turnId).grounds(req, ...rest),
    press: (card, button, who) =>
      o.adminCards?.(card, button, who) ?? (card.startsWith('use:') ? own : box).press(card, button, who),
    host: (group, bot, who) => by(bot).host(group, bot, who),
    query: (text, group, bot) => by(bot).query(text, group, bot),
    readable: (group, bot) => by(bot).readable(group, bot),
    canRead: (group, ref, bot) => by(bot).canRead(group, ref, bot),
    // The rest only depends on what is registered, not on the bot.
    registered: box.registered,
    rejections: box.rejections,
    placeOf: box.placeOf,
    nameOf: box.nameOf,
    claim: box.claim,
    sensitive: box.sensitive,
    exclusive: box.exclusive,
  };
}
