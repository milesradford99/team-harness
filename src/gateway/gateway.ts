// The egress gateway: every outgoing request from the sandbox comes here first (INV-02). It enforces permissions but
// does not decide who has them (D-54):
// 1. Connected systems: maps the method and address to "a resource plus read or write" using the connection settings,
//    asks policy for that permission, and if it is there adds the credential and lets the request pass.
// 2. Everything else may only be read without credentials: anyone can read the built-in public development sites,
//    policy is asked about other public websites (D-60).
// 3. Model requests may only go to the model relay of the service: they get a one-time tag, by which the relay finds
//    the attribution, adds the key and records usage (relay.ts, INV-05).
// Looks only at the method, the address and the headers, and neither reads nor changes the body (INV-11). Every
// decision goes into egress_log with its attribution (log.ts, INV-07).
import type { DatabaseSync } from 'node:sqlite';
import type { Authorizer, EgressDecider, EgressRequest, EgressVerdict, Need, ResourceRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { isNeverHost, isPublicDev, isPublicName, PUBLIC_DEV } from './hosts.ts';
import { judgeProject, judgeRelay, judgeTools, type ProjectsHost, type ToolsHost } from './inside.ts';
import type { Issuers } from './issuers.ts';
import { Keyed, type Passing } from './keyed.ts';
import { createEgressLog, type EgressRecord } from './log.ts';
import { matchGit, need, READS, requestText, resourceAt } from './match.ts';
import { ownLogin, teamKey } from './own-login.ts';
import { within } from './providers.ts';
import type { ModelRelay } from './relay.ts';
import { type SystemConfig, type Systems, systemAt } from './systems.ts';
import { CREDENTIAL_HEADERS, denied, hostOf, type Judged, port, unlisted } from './verdict.ts';

export interface GatewayOptions {
  db: DatabaseSync;
  systems: Systems;
  /**
   * Where fixed credentials come from, and how to issue those that can be issued each time. Fetched every time, so
   * changing one needs no restart.
   */
  issuers: Issuers;
  authorizer: Authorizer;
  /**
   * The model relay (startModelRelay). With it the sandbox can reach the relay's host, and model requests get their
   * one-time tag here.
   */
  relay?: Pick<ModelRelay, 'host' | 'tag'>;
  /** Server-side tools (D-79). */
  tools?: ToolsHost;
  /** Projects without a remote (D-87). */
  projects?: ProjectsHost;
  /**
   * When the network line is on, the model provider's own domains: tasks must not reach them from this machine's
   * address (D-77).
   */
  provider?: string[] | undefined;
  /**
   * For direct mode: no request is blocked; the team's credential is added when it is sufficient, otherwise the login
   * on this machine is used. placeholder is the stand-in credential the agent holds (D-86).
   */
  own?: { placeholder: string };
}

export interface Gateway extends EgressDecider {
  /** The latest decisions, newest first. */
  recent(limit?: number): EgressRecord[];
}

class GatewayImpl implements Gateway {
  readonly #o: GatewayOptions;
  readonly #log;
  readonly #keyed: Keyed;

  constructor(o: GatewayOptions) {
    this.#o = o;
    this.#log = createEgressLog(o.db);
    this.#keyed = new Keyed(o.issuers, o.authorizer, (...a) => this.#ifAllowed(...a));
  }

  get reachableHosts(): string[] {
    const { relay, tools, projects, systems } = this.#o;
    const inside = [relay, tools, projects].flatMap((s) => (s ? [s.host] : []));
    return [...new Set([...inside, ...systems.list().flatMap((s) => s.hosts), ...PUBLIC_DEV])];
  }

  recent = (limit?: number) => this.#log.recent(limit);

  async decide(req: EgressRequest): Promise<EgressVerdict> {
    const url = new URL(req.url);
    const j = await this.#judge({ ...req, method: req.method.toUpperCase() }, url);
    this.#log.record({
      sessionKey: req.sessionKey,
      turnId: req.turnId,
      commander: `${req.commander.channel}:${req.commander.id}`,
      method: req.method,
      host: hostOf(url),
      path: url.pathname,
      verdict: j.verdict.action === 'allow' ? 'allow' : 'deny',
      reason: j.verdict.action === 'deny' ? j.verdict.reason : '',
      action: j.summary,
      credential: j.credential,
      ticket: j.ticket ?? '',
      grantedBy: j.by ?? '',
    });
    return j.verdict;
  }

  async #judge(req: EgressRequest, url: URL): Promise<Judged> {
    if (isNeverHost(url.hostname)) return denied(tr`${hostOf(url)} is a cloud metadata address and cannot be accessed`);
    const { relay, tools, projects, systems, authorizer } = this.#o;
    if (relay && hostOf(url) === relay.host) return judgeRelay(req, url, relay.tag, this.#web(req, SEARCH));
    if (tools && hostOf(url) === tools.host) return judgeTools(req, url, tools);
    if (projects && hostOf(url) === projects.host) {
      return judgeProject(req, url, projects, (what, summary, o) => this.#ifAllowed(req, url, what, summary, o));
    }
    if (this.#o.own) return this.#teamOrOwn(req, url, this.#o.own.placeholder);
    if (within(this.#o.provider ?? [], url.hostname)) {
      return denied(
        tr`${url.hostname} belongs to the model provider. The network line is on, so tasks cannot access it directly`,
      );
    }
    const s = systemAt(systems.list(), url.hostname, Number(port(url)));
    if (!s) return this.#anonymous(req, url);
    if (s.off) return denied(tr`${s.name} was disabled by an admin and cannot be accessed now`);
    if (s.graphql === url.pathname && req.method === 'POST' && !url.search) return this.#keyed.graphql(req, url, s);
    const m = need(s, req.method, req.url);
    const ref = m && { system: s.name, name: m.resource };
    if (m && ref && authorizer.registered(ref)) return this.#keyed.judge(req, url, s, m, ref);
    return this.#unmatched(req, url, s, ref);
  }

  #unmatched(req: EgressRequest, url: URL, s: SystemConfig, ref: ResourceRef | undefined): Judged {
    // For addresses under a registered repository that are not listed, say so. Reading them without the credential
    // would give 404 for private repositories, and the agent would think they do not exist.
    const under = ref ? undefined : resourceAt(s, url);
    if (under && this.#o.authorizer.registered({ system: s.name, name: under })) return denied(unlisted(req, url, s));
    // When the connected system is on a public host such as github.com, unregistered addresses are read as public
    // content without the credential; on internal hosts they are always refused.
    if (isPublicDev(url)) return this.#anonymous(req, url, s);
    return denied(ref ? tr`${ref.name} on ${s.name} is not connected and cannot be accessed` : unlisted(req, url, s));
  }

  /**
   * Direct mode: adds the credential if the resource is registered, this group can use it and the team's credential is
   * sufficient; everything else passes unchanged.
   */
  async #teamOrOwn(req: EgressRequest, url: URL, placeholder: string): Promise<Judged> {
    const { systems, authorizer, issuers } = this.#o;
    const own = ownLogin(req, placeholder);
    const s = systemAt(systems.list(), url.hostname, Number(port(url)));
    if (!s || s.off) return own;
    // GraphQL does not show which repository it touches, so the login on this machine takes precedence if there is one.
    if (s.graphql === url.pathname && req.method === 'POST' && !url.search) {
      return own.login || !teamKey(s, 'read', issuers, url) ? own : this.#keyed.graphql(req, url, s);
    }
    const m = need(s, req.method, req.url);
    const ref = m && { system: s.name, name: m.resource };
    if (!m || !ref || !teamKey(s, m.access, issuers, url) || !authorizer.grounds(req, ref, m.access)) return own;
    return this.#keyed.judge(req, url, s, m, ref);
  }

  /**
   * Reads public content without credentials. s is the system connected on this host, used only for the explanation.
   */
  #anonymous(req: EgressRequest, url: URL, s?: SystemConfig): Judged {
    if ((matchGit(req.method, url)?.access ?? (READS.has(req.method) ? 'read' : 'write')) === 'write') {
      return denied(
        s
          ? unlisted(req, url, s)
          : tr`${url.hostname} is not connected and can only be read. To write, ask an admin to connect it with team-harness connect`,
      );
    }
    const open = { removeHeaders: CREDENTIAL_HEADERS, credential: '' };
    if (isPublicDev(url)) return this.#ifAllowed(req, url, undefined, 'public', open);
    if (!isPublicName(url.hostname) || !['80', '443'].includes(port(url))) {
      return denied(
        tr`${hostOf(url)} is not connected. An admin has to connect internal addresses with team-harness connect before they can be accessed`,
      );
    }
    return this.#ifAllowed(req, url, { kind: 'web', host: url.hostname }, 'web', open);
  }

  /**
   * Whether this turn may read public websites outside the list. Web search depends on it too: the search terms go
   * outside (D-62).
   */
  #web({ sessionKey, turnId, commander }: EgressRequest, host: string): boolean {
    const need = { kind: 'web', host } as const;
    return this.#o.authorizer.authorize({ sessionKey, turnId, commander, need, request: host }).decision === 'allow';
  }

  /**
   * The only way out for allowed requests (D-56): if another check is ever needed after "has permission", it goes here.
   */
  #ifAllowed(req: EgressRequest, url: URL, what: Need | undefined, summary: string, a: Passing): Judged {
    const { projects } = this.#o;
    const { sessionKey, turnId, commander, readOnly } = req;
    const who = { sessionKey, turnId, commander, ...(readOnly ? { readOnly } : {}) };
    const v = what
      ? this.#o.authorizer.authorize({
          ...who,
          need: what,
          request: requestText(req.method, url, what, projects?.host),
        })
      : { decision: 'allow' as const, grounds: undefined };
    if (v.decision === 'deny') return denied(v.reason, summary, v.ticket);
    const { credential, ...headers } = a;
    const { by, ticket } = v.grounds ?? {};
    return {
      verdict: { action: 'allow', ...headers },
      ...{ summary, credential },
      ...(by ? { by } : {}),
      ...(ticket ? { ticket } : {}),
    };
  }
}

export const createGateway = (o: GatewayOptions): Gateway => new GatewayImpl(o);

const SEARCH = tr`Web search`;
