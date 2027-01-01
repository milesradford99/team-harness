// What the team gives the agents (D-86): business repositories, the shared environment, connected systems, server-side
// tools, waiting for checks and reviews, and projects without a remote. It is prepared only here and every bot uses the
// same;
// the sandbox adds approvals and limits, direct mode adds the machine itself. New abilities are wired up here too,
// whatever the mode.
import { createRepoShelves, Projects, readSettings, startProjectHost } from '../config/index.ts';
import type { AccessDesk, Authorizer, ChangeWatcher, RepoShelf, ToolIndex } from '../contracts/index.ts';
import { createToolRunner, Snapshots } from '../executor/index.ts';
import {
  createGateway,
  createSystems,
  createWatcher,
  type Gateway,
  type GatewayOptions,
  gitSource,
  Issuers,
  type Systems,
} from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { Seat } from '../session/index.ts';
import { createToolbox, ToolStore } from '../tools/index.ts';
import type { Alarm } from './line.ts';
import { logTo } from './log.ts';
import { createRepoSync, gitRepos } from './repo-sync.ts';
import { siteNotices } from './site-notices.ts';
import type { State } from './state.ts';
import { ToolLogins } from './tool-logins.ts';

/** Every item is required and shared by the bots: a mode that leaves one out does not pass the type check. */
export interface Team {
  /** Projects without a remote (D-87). */
  projects: Projects;
  /** The team's shared environment (D-75). */
  snapshots: Snapshots;
  /** Looks at the checks and reviews of pull requests (D-70). */
  watcher: ChangeWatcher;
  /** The catalog of server-side tools (D-79). */
  toolIndex: ToolIndex;
}

/** The half for the executor: one shared by the bots in the sandbox and one by those in direct mode (D-88). */
export interface TeamInside {
  gateway: Gateway;
  systems: Systems;
  shelf: RepoShelf;
  snapshots: Snapshots;
  /** The address the `th` command connects to. */
  toolsUrl: string;
  /** Where projects without a remote are served. */
  projectsUrl: string;
  close(): Promise<void>;
}

/**
 * gateway: the few things that differ between the modes. gitLogin: repositories without a connected credential are
 * fetched with this machine's git login.
 */
export interface InsideOptions extends Pick<GatewayOptions, 'relay' | 'provider' | 'own'> {
  gitLogin?: boolean;
}

export interface OpenedTeam {
  team: Team;
  inside(o: InsideOptions): Promise<TeamInside>;
  close(): Promise<void>;
}

/**
 * One for each bot of a mode, by number; empty for the first bot. When the configuration changes a new one is opened,
 * and the old one is closed after its tasks (D-109).
 */
export interface Side {
  seats: Map<string | undefined, Seat>;
  /** How often a session has asked the model so far. */
  requests(sessionKey: string): number;
  close(): Promise<void>;
}

export async function openTeam(
  state: State,
  access: AccessDesk & Authorizer,
  alarm: (a: Alarm) => void,
): Promise<OpenedTeam> {
  const { dataDir, db, secrets } = state;
  const issuers = new Issuers(secrets.forGateway);
  const systems = createSystems(db);
  const proxy = () => {
    try {
      return readSettings(dataDir)?.line?.proxy ?? '';
    } catch {
      return '';
    }
  };
  const projects = new Projects(dataDir);
  const shelves = createRepoShelves({
    ...{ dataDir, projects },
    source: (ref) => gitSource(systems, issuers, ref),
  });
  /** How many open sides may use this machine's git login; the mirrors are shared, and so is what updates them. */
  let logins = 0;
  const sync = createRepoSync({
    shelf: () => shelves(logins > 0),
    all: () => gitRepos(systems),
    grounds: access.grounds,
  });
  // Tool processes and agents are separate, and a credential is only handed to that one process when it is called
  // (INV-17).
  const tools = await createToolbox({
    store: new ToolStore(db),
    runner: createToolRunner(dataDir, 'brain', proxy),
    authorizer: access,
    canRead: access.canRead,
    key: secrets.forGateway,
    logins: new ToolLogins(db, secrets.logins),
    onLogin: siteNotices(alarm),
    repos: sync.answer,
    systems: (group, bot) =>
      systems.list().flatMap(({ name, about, off, resources, sensitive = [] }) => {
        const readable = [...resources, ...sensitive].some((r) =>
          access.canRead(group, { system: name, name: r }, bot),
        );
        return about && !off && readable ? [`${name}: ${about}`] : [];
      }),
  });
  const snapshots = new Snapshots({ dataDir, log: logTo(tr`Environment`) });
  return {
    team: { projects, snapshots, watcher: createWatcher(systems, issuers), toolIndex: tools },
    async inside({ gitLogin = false, ...how }) {
      // Where the gateway does not check requests, the project's address contains a password and does not go through
      // the gateway.
      const host = await startProjectHost(projects, { direct: !!how.own });
      const shelf = shelves(gitLogin);
      if (gitLogin) logins++;
      const gateway = createGateway({ ...how, db, systems, issuers, authorizer: access, tools, projects: host });
      return {
        ...{ gateway, systems, snapshots, shelf },
        ...{ toolsUrl: tools.url, projectsUrl: host.url },
        close() {
          if (gitLogin) logins--;
          return host.close();
        },
      };
    },
    close() {
      sync.stop();
      return tools.close();
    },
  };
}
