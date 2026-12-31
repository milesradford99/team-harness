// Bots in the sandbox (the default): the agent runs in a sandbox, all network access goes through the gateway, the
// model through the brain's relay, and access is decided for each group and person.
import type { Computers } from '../computers/index.ts';
import { type Bot, DEFAULT_SETUP, type OwnSettings, type Service } from '../config/index.ts';
import type { Card, EgressDecider, Identity, PressResult, Ticket, TicketNotice } from '../contracts/index.ts';
import { createExecutor } from '../executor/index.ts';
import { createUsageLedger, startModelRelay } from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { Seat } from '../session/index.ts';
import { onComputers } from './computers.ts';
import { type Alarm, guardOf, type LineReports, openLine, providerDomains, watched } from './line.ts';
import type { State } from './state.ts';
import type { OpenedTeam, Side } from './team.ts';

/** The session layer and the admins' notices are only built later; these ask for them when needed. */
export interface Later {
  announce(t: Ticket, notice: TicketNotice, turnId: number): void;
  press(card: string, button: string, by: Identity): PressResult | undefined;
  /** One private card for several people, and replacing it. */
  tell(card: Card, people: string[]): Promise<boolean>;
  settle(card: Card): Promise<void>;
  /** Tells all admins something in a private message. */
  alarm(a: Alarm): void;
  /** Writes docs/ of the Harness repository into this directory of a new thread. */
  docs(into: string): Promise<void>;
}

/**
 * The line used by model requests, shared by the bots that go through it. If its exit is not right yet the service
 * starts as usual; model requests are disabled at first and continue by themselves once it is.
 */
async function modelLine(state: State, all: Bot[], reports: LineReports) {
  const bots = all.filter((b) => b.settings.line);
  const [first] = bots;
  const line = first?.settings.line;
  if (!line) return undefined;
  const open = await openLine(state, { line, direct: false });
  const names = bots.map((b) => b.name ?? tr`the default bot`);
  const guard = guardOf(first.settings, line, open.send, reports.check('sandboxed', names));
  reports.wake('sandboxed', () => guard.wanted());
  await guard.check();
  const close = () => {
    guard.stop();
    open.close();
  };
  return {
    send: watched(open.send, guard),
    ready: () => guard.ready(),
    provider: [...new Set(bots.flatMap((b) => providerDomains(b.settings, line)))],
    close,
  };
}

/**
 * The gateway uses it to know whose session it is (INV-19): it is stamped in the brain and nothing written in the
 * sandbox can change it.
 */
const stamped = (inner: EgressDecider, bot: string | undefined): EgressDecider => ({
  get reachableHosts() {
    return inner.reachableHosts;
  },
  decide: ({ bot: _, ...req }) => inner.decide({ ...req, ...(bot ? { bot } : {}) }),
});

export async function sandboxed(
  state: State,
  bots: Bot[],
  opened: OpenedTeam,
  later: Later,
  computers: Computers | undefined,
  reports: LineReports,
): Promise<Side> {
  const { dataDir, db, secrets } = state;
  // The sandbox can only reach the brain's model relay, not the model service itself; the key exists only in the relay
  // (INV-01, INV-05).
  const ledger = createUsageLedger(db);
  const line = await modelLine(state, bots, reports);
  const relay = await startModelRelay({
    ledger,
    source: (id) => {
      const bot = bots.find((b) => b.id === id);
      const model = bot?.settings.model;
      const through = bot?.settings.line ? { line } : {};
      return model && { upstream: model.url, auth: model.auth, key: () => secrets.get(model.account), ...through };
    },
  });
  const inside = await opened.inside({ relay, provider: line?.provider });
  /** One executor per bot; only the agent, the model and the stamped owner differ, the rest is shared (D-88). */
  const seat = (b: Bot): Seat => {
    const { id, settings } = b;
    const own = onComputers(b) ? computers : undefined;
    const { agent, model, harness } = settings as OwnSettings & { model: Service };
    const executor = createExecutor({
      ...{ dataDir, agent: agent ?? 'claude-code' },
      run: {
        sandbox: {
          ...{ decider: stamped(inside.gateway, id), modelUrl: relay.url, toolsUrl: inside.toolsUrl },
          ...{ model: model.name, images: model.images ?? false, effort: model.effort, context: model.context },
        },
      },
      ...{ snapshots: inside.snapshots, projectsUrl: inside.projectsUrl, computers: own },
      ...(harness ? { harness: { url: harness, docs: later.docs, defaultSetup: DEFAULT_SETUP } } : {}),
    });
    return { executor, shelf: inside.shelf, computers: own };
  };
  return {
    seats: new Map(bots.map((b) => [b.id, seat(b)])),
    requests: (sessionKey) => ledger.rows({ sessionKey }).length,
    close: async () => {
      line?.close();
      await Promise.all([relay.close(), inside.close()]);
    },
  };
}
