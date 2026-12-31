// How the team's credentials reach the agent in direct mode (D-86): requests first go to the service's splitter; those
// to connected systems get the team's credentials, the rest stay as they are.
import { join } from 'node:path';
import { machineCerts, machineProxy } from '../config/index.ts';
import type { Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { createSwapper, type DirectTeam, PLACEHOLDER } from '../executor/index.ts';
import { ownLogin, type Splitter, startSplitter } from '../gateway/index.ts';
import type { TeamSide } from './direct-line.ts';
import type { State } from './state.ts';
import type { OpenedTeam, TeamInside } from './team.ts';

interface DirectTeamAccess {
  /** Given when the splitter is opened. */
  side: TeamSide;
  /** The half for the executor, once the splitter is open. */
  access(splitter: Pick<Splitter, 'url'>): DirectTeam;
  /** Remembers whose turn it is, so requests can be attributed to them (INV-07). */
  counted(e: Executor): Executor;
}

async function openDirectTeam({ dataDir }: State, team: TeamInside): Promise<DirectTeamAccess> {
  const { gateway, systems, toolsUrl } = team;
  const turns = new Map<string, Pick<TurnRequest, 'sessionKey' | 'turnId' | 'commander'>>();
  const hosts = () => systems.list().flatMap((s) => (s.off ? [] : s.hosts));
  const tools = new URL(toolsUrl);
  const swapper = await createSwapper({
    dir: join(dataDir, 'direct'),
    trusted: machineCerts(),
    has: (host, port) =>
      (host === tools.hostname && port === Number(tools.port)) ||
      hosts().some((h) => h === `${host}:${port}` || (h === host && (port === 443 || port === 80))),
    judge: async (who, q) => {
      const turn = turns.get(who);
      // Background programs left after a task ends no longer get the team's credentials; the machine's own logins still
      // work.
      return turn ? gateway.decide({ ...turn, ...q }) : ownLogin(q, PLACEHOLDER).verdict;
    },
  });
  async function* run(e: Executor, req: TurnRequest): AsyncIterable<TurnEvent> {
    const who = `t${req.turnId}`;
    const { sessionKey, turnId, commander } = req;
    turns.set(who, { sessionKey, turnId, commander });
    try {
      yield* e.runTurn(req);
    } finally {
      turns.delete(who);
    }
  }
  return {
    side: { team: swapper, env: machineProxy },
    access: (splitter) => ({
      ...{ toolsUrl, hosts, trust: swapper.trust },
      proxy: (turnId) => splitter.url(`t${turnId}`),
    }),
    counted: (e) => ({ ...e, runTurn: (req) => run(e, req) }),
  };
}

/** The half of a direct-mode bot that does not depend on the configuration. */
export interface DirectBase {
  inside: TeamInside;
  creds: DirectTeamAccess;
  /**
   * The splitter used without a network line: it only adds credentials, everything else leaves the machine as usual and
   * never touches the line (D-89).
   */
  plain: Splitter;
  close(): Promise<void>;
}

/**
 * Only one is opened while the service runs and it is kept when the configuration changes: the password and certificate
 * are at fixed places in the data directory, and two would overwrite each other's (D-109).
 */
export async function openDirectBase(state: State, opened: OpenedTeam): Promise<DirectBase> {
  const inside = await opened.inside({ own: { placeholder: PLACEHOLDER }, gitLogin: true });
  const creds = await openDirectTeam(state, inside);
  const plain = await startSplitter(creds.side);
  const close = async () => {
    plain.close();
    await inside.close();
  };
  return { inside, creds, plain, close };
}
