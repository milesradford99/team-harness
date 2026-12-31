// The three services on this machine: the model relay, server-side tools (D-79) and projects without a remote (D-87).
// The sandbox can only reach them through the gateway, and the attribution goes along in a one-time tag added by the
// gateway (INV-05, INV-07).
import type { Access, EgressRequest, Need, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { matchGit } from './match.ts';
import { type ModelRelay, RELAY_HEADER } from './relay.ts';
import { CREDENTIAL_HEADERS, denied, type Judged } from './verdict.ts';

/** Where the server-side tools listen and how tags are issued; brain takes it from the tools module. */
export interface ToolsHost {
  host: string;
  /** The added headers, containing the attribution of this turn. */
  tag(who: Pick<EgressRequest, 'sessionKey' | 'turnId' | 'commander' | 'readOnly'>): [string, string];
}

/**
 * Requests to the model relay: only the Messages API and reads pass; the client's own authorization and tag headers are
 * removed and replaced with a one-time tag from the gateway.
 * The attribution comes from the runner's channel (INV-07); nothing written in the request counts.
 */
export function judgeRelay(req: EgressRequest, url: URL, tag: ModelRelay['tag'], web: boolean): Judged {
  // The batch API does not pass: it can hold many requests, whose usage and tools could not all be seen.
  const messages = ['/v1/messages', '/v1/messages/count_tokens'].includes(url.pathname);
  if (!(req.method === 'POST' && messages) && !['GET', 'HEAD'].includes(req.method)) {
    return denied(
      tr`The model relay only accepts the Messages API (POST /v1/messages), not ${req.method} ${url.pathname}`,
    );
  }
  const t = tag({
    sessionKey: req.sessionKey,
    turnId: req.turnId,
    commander: `${req.commander.channel}:${req.commander.id}`,
    web,
    bot: req.bot,
  });
  return {
    verdict: { action: 'allow', removeHeaders: [...CREDENTIAL_HEADERS, RELAY_HEADER], setHeaders: [[RELAY_HEADER, t]] },
    summary: 'model-relay',
    credential: '',
  };
}

/**
 * Calling server-side tools, and `th-repo` saying which repositories it used (D-127): only these two addresses pass. Which tool may be used and whether approval is needed is asked of
 * policy on the tools side, which reads the arguments; the gateway does not read bodies (INV-11).
 */
export function judgeTools(req: EgressRequest, url: URL, tools: ToolsHost): Judged {
  const summary = { '/th': 'tools', '/repos': 'repositories' }[url.pathname];
  if (req.method !== 'POST' || !summary || url.search) {
    return denied(tr`Server-side tools can only be called with the th command`);
  }
  const { sessionKey, turnId, commander, readOnly } = req;
  const [name, value] = tools.tag({ sessionKey, turnId, commander, ...(readOnly ? { readOnly } : {}) });
  return {
    verdict: { action: 'allow', removeHeaders: [...CREDENTIAL_HEADERS, name], setHeaders: [[name, value]] },
    summary,
    credential: '',
  };
}

/** Where projects without a remote listen and how tags are issued; brain takes it from the config module. */
export interface ProjectsHost {
  host: string;
  /** The system name registered in the permissions. */
  system: string;
  tag(): [string, string];
  moved(name: string): boolean;
}

/**
 * Which project is wanted, for reading or writing; anything that is not a git address or is written irregularly is not
 * recognized. A project that moved only gives its new address, so being able to read it is enough, and whether it can
 * be written is decided at the new repository.
 */
function projectNeed(
  req: EgressRequest,
  url: URL,
  { system, moved }: ProjectsHost,
): { ref: ResourceRef; access: Access } | undefined {
  const git = url.href === req.url ? matchGit(req.method, url) : undefined;
  if (!git || !/^[a-z0-9-]+$/.test(git.path)) return undefined;
  return { ref: { system, name: git.path }, access: moved(git.path) ? 'read' : git.access };
}

/**
 * Projects without a remote: the same permissions and approvals as repositories on a platform (allow), with a one-time
 * tag added instead of a credential.
 */
export function judgeProject(
  req: EgressRequest,
  url: URL,
  host: ProjectsHost,
  allow: (what: Need, summary: string, o: { removeHeaders: string[]; credential: string }) => Judged,
): Judged {
  const what = projectNeed(req, url, host);
  if (!what) return denied(tr`Local projects only support git clone, fetch and push`);
  const [name, value] = host.tag();
  const summary = `${what.access} ${what.ref.system}/${what.ref.name}`;
  const removeHeaders = [...CREDENTIAL_HEADERS, name];
  const j = allow({ kind: 'resource', ...what }, summary, { removeHeaders, credential: '' });
  return j.verdict.action === 'deny' ? j : { ...j, verdict: { ...j.verdict, setHeaders: [[name, value]] } };
}
