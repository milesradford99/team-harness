// Which repositories of the connected code platforms can be chosen, and how to connect them: used by the step for the
// code platform, the step for the team's repositories and the admin console.
import {
  asRepos,
  createSystems,
  Issuers,
  PRESETS,
  type Preset,
  presetSystem,
  probe,
  type Reachable,
  reachableRepos,
  SITES,
  type SystemConfig,
} from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { refuseBad, useSystem } from '../access-config.ts';
import { cliUser } from '../state.ts';
import { mark, marks, type Web } from './context.ts';

export const PLATFORM_NAMES: Record<Preset, string> = { github: 'GitHub', gitlab: 'GitLab', gitee: 'Gitee' };
export const platformOf = (v: string | null | undefined): Preset | undefined => PRESETS.find((p) => p === v);

/** How a platform is going to be connected: noted here until repositories are selected. */
export interface Plan {
  kind: Preset;
  host: string;
  /** The number and home page of the GitHub App; missing with a token. */
  app?: { id: string; page: string };
  /** Which account the token belongs to; the git login of Gitee needs it. */
  login?: string;
  /** No credentials, uses this machine's own git login (direct mode, D-86). */
  own?: boolean;
  /** Systems on the internal network also need IP:port. */
  address?: string;
}

const APP_KEY = 'github-app';
/** Looks by its name like the repository for the Harness. */
export const HARNESS_NAME = /harness/i;

export function planOf(w: Web, kind: Preset): Plan | undefined {
  const saved = marks(w).get(`plan:${kind}`);
  if (saved) return JSON.parse(saved) as Plan;
  // Connected with a command.
  const s = systemsOf(w).find((x) => x.name === kind);
  if (!s || (!s.issue && !w.state.secrets.get(kind))) return undefined;
  const [host = SITES[kind], address] = s.hosts;
  const app = s.issue && { id: s.issue.id, page: '' };
  return {
    kind,
    host,
    ...(app ? { app } : {}),
    ...(address && host !== SITES[kind] ? { address } : {}),
    ...(s.auth?.gitUser ? { login: s.auth.gitUser } : {}),
  };
}

export function savePlan(w: Web, p: Plan) {
  mark(w, `plan:${p.kind}`, JSON.stringify(p));
  w.reachable.delete(p.kind);
}

export function dropPlan(w: Web, kind: Preset) {
  mark(w, `plan:${kind}`, undefined);
  w.reachable.delete(kind);
}

/** Which repositories the GitHub App is installed in. */
async function installed(w: Web, p: Plan): Promise<Reachable> {
  const app = new Issuers(w.state.secrets.forGateway).of(repoConfig(p, []));
  return { login: '', repos: asRepos((await app?.repositories?.()) ?? []), chosen: (await app?.chosen?.()) ?? [] };
}

/**
 * Asks the platform with the current key which repositories it can reach. Remembers the answer; again asks once more.
 */
export async function reach(w: Web, p: Plan, again = false): Promise<Reachable> {
  const kept = w.reachable.get(p.kind);
  if (kept?.repos.length && !again) return kept;
  const { secrets } = w.state;
  const token = secrets.get(p.kind) ?? '';
  const got = p.app ? await installed(w, p) : await reachableRepos(p.kind, p.host, token);
  w.reachable.set(p.kind, got);
  return got;
}

export function repoConfig(p: Plan, resources: string[], sensitive: string[] = []): SystemConfig {
  const own = p.host !== SITES[p.kind];
  const c = presetSystem(p.kind, {
    resources,
    sensitive,
    ...(own ? { hosts: [p.host, ...(p.address ? [p.address] : [])] } : {}),
    ...(p.app ? { appId: p.app.id, key: APP_KEY } : {}),
    ...(p.kind === 'gitee' ? { gitUser: p.login || 'oauth2' } : {}),
  });
  if (!p.own) return c;
  const { keys: _, ...rest } = c;
  return rest;
}

/** Connects them, effective immediately. Not connected if an attack case was not blocked. */
export function connectRepos(w: Web, p: Plan, resources: string[], sensitive: string[]) {
  const c = repoConfig(p, resources, sensitive);
  refuseBad(c);
  const leaks = probe(c);
  if (leaks.length)
    throw new Error(
      tr`Cannot connect it: the following ways around the rules were not blocked (${leaks.join(tr`. `)}).`,
    );
  useSystem(w.state.db, c, cliUser());
}

export const systemsOf = (w: Web) => createSystems(w.state.db).list();

/** Which platform this domain belongs to. */
export const kindOf = (w: Web, host: string): Preset | undefined =>
  (Object.entries(SITES).find(([, h]) => h === host)?.[0] as Preset | undefined) ??
  platformOf(systemsOf(w).find((s) => s.hosts.includes(host))?.name);

/** The page for choosing which repositories the App is installed in. */
export const installPage = (p: Plan) =>
  p.app?.page ? `${p.app.page}/installations/new` : `https://${p.host}/settings/installations`;

export const saveAppKey = (w: Web, pem: string) => w.state.secrets.set({ name: APP_KEY }, pem);
