// Wires up each bot by the configuration (D-88): those in the sandbox form one set and those in direct mode another;
// what the team provides is prepared once and shared by both.
// There is also only one set of access records, and policy picks the sandbox or direct rules by bot.
// When the configuration changes, another generation is wired up and replaces this one when ready; the old generation
// is closed once the tasks using it have finished (D-109).
import type { Computers } from '../computers/index.ts';
import { type Bot, everyBot, type Settings } from '../config/index.ts';
import type { AccessDesk } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { AccessHistory, createDesk } from '../policy/index.ts';
import type { Crew, Seat } from '../session/index.ts';
import { accountAt, direct, isDirectBot } from './direct.ts';
import { type DirectBase, openDirectBase } from './direct-team.ts';
import { type LineReports, lineReports } from './line.ts';
import { watchLogin } from './login-watch.ts';
import { planOf, watchPlan } from './plan.ts';
import { type Later, sandboxed } from './sandboxed.ts';
import type { State } from './state.ts';
import { openTeam, type Side, type Team } from './team.ts';

/** All bots wired up by one configuration. */
export interface Generation extends Crew {
  bots: Bot[];
  requests: Side['requests'];
  /** From now on the access rules and the state of the line follow this generation. */
  use(): void;
  close(): Promise<void>;
}

export interface Seats extends Team {
  desk: AccessDesk;
  /**
   * Wires up a new generation that is not in use yet. computers: members' computers, shared by the bots (D-85, D-95).
   */
  open(settings: Settings, computers: Computers | undefined): Promise<Generation>;
  close(): Promise<void>;
}

export async function openSeats(state: State, later: Later): Promise<Seats> {
  /** Which bots are in direct mode now. */
  let outside = new Set<string | undefined>();
  const desk = createDesk({
    ...{ db: state.db, onTicket: later.announce, adminCards: later.press },
    direct: (bot) => outside.has(bot),
  });
  const opened = await openTeam(state, desk, later.alarm);
  const lines = lineReports(state.db, later.alarm);
  // Access cards and records show names, not numbers of apps.
  const names = new AccessHistory(state.db);
  let base: Promise<DirectBase> | undefined;

  /** Adds what every bot has: recording the subscription usage, and saying so when a login no longer works. */
  const watched = (bot: Bot, seat: Seat, line: LineReports): Seat => {
    const { id, settings } = bot;
    const whose = () => (id ? tr` (bot "${names.nameOf(`bot:${id}`)}")` : '');
    const key = planOf(settings);
    const executor = watchPlan(seat.executor, state.db, (s) => key && (accountAt(state.db, bot, s) ?? key));
    const up = () => !settings.line || line.up(isDirectBot(bot) ? 'direct' : 'sandboxed');
    return { ...seat, ...watchLogin(executor, { tell: later.alarm, whose, up }) };
  };

  async function open(settings: Settings, computers: Computers | undefined): Promise<Generation> {
    const bots = everyBot(settings);
    const own = bots.filter(isDirectBot);
    const box = bots.filter((b) => !isDirectBot(b));
    for (const { id, name } of bots) if (id && name) names.remember(`bot:${id}`, name);
    const reports = lines.next();
    const sides: Side[] = [];
    const close = async () => {
      for (const s of sides) await s.close();
    };
    try {
      if (box.length) sides.push(await sandboxed(state, box, opened, later, computers, reports));
      if (own.length) {
        base ??= openDirectBase(state, opened).catch((e) => {
          base = undefined;
          throw e;
        });
        sides.push(await direct(state, own, await base, later, computers, reports));
      }
    } catch (e) {
      await close();
      throw e;
    }
    const seats = new Map(sides.flatMap((s) => [...s.seats]));
    const seatOf = (b: Bot) => watched(b, seats.get(b.id) as Seat, reports);
    const [first, ...others] = bots as [Bot, ...Bot[]];
    return {
      first: seatOf(first),
      others: Object.fromEntries(others.map((b) => [b.id as string, seatOf(b)])),
      ...{ bots, close },
      // A session belongs to only one side.
      requests: (sessionKey) => sides.reduce((n, s) => n || s.requests(sessionKey), 0),
      use() {
        outside = new Set(own.map((b) => b.id));
        reports.use();
      },
    };
  }

  return {
    ...opened.team,
    ...{ desk, open },
    close: async () => {
      await base?.then((b) => b.close());
      await opened.close();
    },
  };
}
