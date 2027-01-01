// Signing in (D-97), following the MCP authorization specification (2026-07-28): finding out where to sign in,
// registering automatically, building the sign-in address, exchanging, refreshing and revoking tokens.
// Runs in the service and the admin console, not in tool processes: the refresh token must not be handed out (INV-22).
// The protocol is done by the official SDK,
// and what it lacks is added here: checking that the answer comes from the same authorization server (RFC 9207),
// registering as a local program, and connecting only to declared HTTPS addresses.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  selectResourceURL,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { ToolLogin } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { BUILTINS } from './builtin.ts';
import type { Tool } from './manifest.ts';
import type { Builtin } from './vendors/builtin.ts';

const TIMEOUT_MS = 15_000;
/** Ways to prove who we are; those without a secret come first. */
const WAYS = ['client_secret_basic', 'client_secret_post'];

/**
 * The other side clearly says that this authorization or identity is no longer valid: trying again is pointless,
 * signing in again is needed.
 */
export class LoginLost extends Error {}

/** A sign-in that was started and has not come back yet, kept only in memory. */
export interface LoginStart {
  /** The address for the admin to open. */
  url: string;
  state: string;
  verifier: string;
  /** The other side promised to say who it is when coming back; without that it is not accepted. */
  signs: boolean;
  /** Everything but the tokens is settled. */
  target: Omit<ToolLogin, 'access' | 'at' | 'renewed'>;
}

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Only connects to declared addresses, only over HTTPS: the other side's public information may name any address, and
 * following it could lead into the internal network.
 */
function within(connect: string[]): Fetch {
  const allowed = (host: string) =>
    connect.some((c) => (c.startsWith('*.') ? host.endsWith(c.slice(1)) : host === c.toLowerCase()));
  return async (to, init) => {
    const url = new URL(to);
    const host = `${url.hostname}:${url.port || 443}`;
    if (url.protocol !== 'https:') throw new Error(tr`The authorization server address ${url.origin} is not HTTPS`);
    if (!allowed(host)) throw new Error(tr`The authorization server address ${host} is not in the declared connect`);
    return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((e: Error & { cause?: Error }) => {
      throw new Error(tr`Cannot connect to ${host}: ${e.cause?.message || e.message}`);
    });
  };
}

/**
 * First asks once without a token: services that need signing in answer 401 and say where to sign in and which scopes
 * to request.
 */
async function ask(server: string, fetchFn: Fetch) {
  const r = await fetchFn(server, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  await r.body?.cancel();
  return r.status === 401 ? extractWWWAuthenticateParams(r) : {};
}

const secretOf = (c: ToolLogin['client']) =>
  ({
    client_id: c.id,
    ...(c.secret ? { client_secret: c.secret } : {}),
    ...(c.method ? { token_endpoint_auth_method: c.method } : {}),
  }) as OAuthClientInformationMixed;

/** Exchanging tokens only needs to know where to go and how to prove who we are. */
const metadataOf = (l: LoginStart['target']) => ({
  issuer: l.issuer,
  authorization_endpoint: l.issuer,
  token_endpoint: l.tokenUrl,
  response_types_supported: ['code'],
  ...(l.client.method ? { token_endpoint_auth_methods_supported: [l.client.method] } : {}),
});

/** Given in the built-in declarations: after how many days to sign in again, and how to find out who signed in. */
export const signInOf = (t: Tool): NonNullable<Builtin['signIn']> => BUILTINS[t.use ?? '']?.signIn ?? {};

const urlOf = (t: Tool) => (t.mcp && 'url' in t.mcp ? t.mcp.url : '');

/**
 * redirect: the address to come back to. Every sign-in registers anew, so that authorizations are independent, and
 * revoking the old one or canceling the new one does not affect the other.
 */
export async function startLogin(t: Tool, redirect: string): Promise<LoginStart> {
  const server = urlOf(t);
  const fetchFn = within(Object.values(t.connect));
  const { resourceMetadataUrl, scope: wanted } = await ask(server, fetchFn);
  const about = await discoverOAuthProtectedResourceMetadata(
    server,
    resourceMetadataUrl ? { resourceMetadataUrl } : {},
    fetchFn,
  ).catch((e: Error) => {
    throw new Error(
      tr`This service does not support signing in, or its information cannot be read right now: ${e.message}`,
    );
  });
  await selectResourceURL(server, {} as Parameters<typeof selectResourceURL>[1], about);
  const issuer = about.authorization_servers?.[0];
  if (!issuer) throw new Error(tr`This service does not say where to sign in`);
  const meta = await discoverAuthorizationServerMetadata(issuer, { fetchFn });
  if (!meta) throw new Error(tr`Cannot read the information of the authorization server ${issuer}`);
  // Who it claims to be must match where the information was read, or it may be posing as another one (RFC 8414,
  // section 3.3).
  if (new URL(meta.issuer).href !== new URL(issuer).href)
    throw new Error(tr`The information of the authorization server ${issuer} does not match its address`);
  if (!meta.code_challenge_methods_supported?.includes('S256'))
    throw new Error(tr`The authorization server does not support PKCE, so signing in would not be safe`);
  if (new URL(meta.authorization_endpoint).protocol !== 'https:')
    throw new Error(tr`The address of the sign-in page is not HTTPS`);
  const scope = t.login?.scopes?.join(' ') ?? wanted ?? about.scopes_supported?.join(' ');
  const methods = meta.token_endpoint_auth_methods_supported;
  const register = async (): Promise<ToolLogin['client']> => {
    if (!meta.registration_endpoint)
      throw new Error(tr`This service does not support automatic registration; paste a token instead`);
    const method = !methods || methods.includes('none') ? 'none' : (WAYS.find((m) => methods.includes(m)) ?? 'none');
    const c = await registerClient(issuer, {
      metadata: meta,
      clientMetadata: {
        client_name: 'Team Harness',
        redirect_uris: [redirect],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: method,
        // Programs returning to a local address must say so, or some authorization servers refuse them (section
        // "Application Type" of the specification).
        ...{ application_type: 'native' },
      },
      ...(scope ? { scope } : {}),
      fetchFn,
    });
    const used = c.token_endpoint_auth_method ?? method;
    return { id: c.client_id, ...(c.client_secret ? { secret: c.client_secret } : {}), redirect, method: used };
  };
  const client = await register();
  const state = randomBytes(32).toString('base64url');
  const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
    ...{ metadata: meta, clientInformation: secretOf(client), redirectUrl: redirect, state, resource: about.resource },
    ...(scope ? { scope } : {}),
  });
  const { revocation_endpoint: revoke } = meta as { revocation_endpoint?: string };
  return {
    ...{ url: authorizationUrl.href, state, verifier: codeVerifier },
    signs: !!(meta as Record<string, unknown>).authorization_response_iss_parameter_supported,
    target: {
      ...{ server, issuer: meta.issuer, tokenUrl: meta.token_endpoint, client, resource: about.resource },
      ...(revoke ? { revokeUrl: revoke } : {}),
    },
  };
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Whether this is the answer to this very sign-in. */
export const isBack = (s: LoginStart, q: URLSearchParams) => same(q.get('state') ?? '', s.state);

function tokensOf({ access_token, refresh_token, expires_in }: OAuthTokens, now: number) {
  return {
    access: access_token,
    ...(refresh_token ? { refresh: refresh_token } : {}),
    // If no new expiry is given after refreshing, the old one must not be reused.
    until: expires_in === undefined ? undefined : now + expires_in * 1000,
    renewed: now,
  };
}

/**
 * Exchanges tokens. First checks that it is the same authorization server that answered, then looks at what it says; if
 * it is not, its error reason cannot be trusted either.
 */
export async function finishLogin(t: Tool, s: LoginStart, q: URLSearchParams): Promise<ToolLogin> {
  const iss = q.get('iss');
  if (iss === null ? s.signs : iss !== s.target.issuer)
    throw new Error(
      tr`The answer came from a different authorization server than the one the sign-in started with; sign in again`,
    );
  const error = q.get('error');
  if (error)
    throw new Error(
      error === 'access_denied'
        ? tr`The sign-in was canceled`
        : tr`The authorization server refused the sign-in (${error.slice(0, 60)})`,
    );
  const { target } = s;
  const now = Date.now();
  const tokens = await exchangeAuthorization(target.issuer, {
    ...{ metadata: metadataOf(target), clientInformation: secretOf(target.client) },
    ...{ authorizationCode: q.get('code') ?? '', codeVerifier: s.verifier, redirectUri: target.client.redirect },
    ...(target.resource ? { resource: target.resource } : {}),
    fetchFn: within(Object.values(t.connect)),
  });
  const { days } = signInOf(t);
  const expires = days === undefined ? undefined : new Date(now + days * 24 * 3600_000).toLocaleDateString('sv-SE');
  return clean({ ...target, ...tokensOf(tokens, now), at: now, expires });
}

/** Drops fields that are undefined, so that saving to a file and reading it back gives the same. */
const clean = (v: { [K in keyof ToolLogin]: ToolLogin[K] | undefined }): ToolLogin =>
  Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as unknown as ToolLogin;

/**
 * Gets new tokens. Throws LoginLost if the other side no longer accepts it; throws something else if it cannot be
 * reached or failed, and the old one can be used once more.
 */
export async function renewLogin(t: Tool, l: ToolLogin): Promise<ToolLogin> {
  if (!l.refresh) throw new LoginLost(tr`the sign-in has expired`);
  const now = Date.now();
  try {
    const tokens = await refreshAuthorization(l.issuer, {
      ...{ metadata: metadataOf(l), clientInformation: secretOf(l.client), refreshToken: l.refresh },
      ...(l.resource ? { resource: l.resource } : {}),
      fetchFn: within(Object.values(t.connect)),
    });
    return clean({ ...l, ...tokensOf(tokens, now) });
  } catch (e) {
    const gone = ['invalid_grant', 'invalid_client', 'unauthorized_client'];
    if (e instanceof OAuthError && gone.includes(e.errorCode))
      throw new LoginLost(tr`the other side returned ${e.errorCode}`);
    throw e;
  }
}

/**
 * Tells the other side it is no longer used (RFC 7009). Returns true if revoked; if there is no such API or it failed,
 * the admin has to revoke it themselves. The tool may already be removed, so only the addresses recorded at sign-in are
 * used.
 */
export async function revokeLogin(l: ToolLogin): Promise<boolean> {
  if (!l.revokeUrl) return false;
  const { id, secret, method } = l.client;
  const body = new URLSearchParams({ token: l.refresh ?? l.access });
  body.set('token_type_hint', l.refresh ? 'refresh_token' : 'access_token');
  const basic = secret && method !== 'client_secret_post' && method !== 'none';
  if (!basic) body.set('client_id', id);
  if (secret && !basic) body.set('client_secret', secret);
  const authorization = `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret ?? '')}`).toString('base64')}`;
  try {
    const { hostname, port } = new URL(l.revokeUrl);
    const r = await within([`${hostname}:${port || 443}`])(l.revokeUrl, {
      ...{ method: 'POST', redirect: 'error', body },
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...(basic ? { authorization } : {}) },
    });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}
