// Creates a GitHub App in one click: the permissions are written into a manifest given to GitHub, the person clicks
// "Create", GitHub comes back with a one-time code,
// and that is exchanged for the App ID and the private key. No need to go through the settings page choosing
// permissions and downloading the key.
// https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest

import { tr } from '../lang/index.ts';
import type { RepoInfo } from './repos.ts';

/** No workflows: the bot cannot change CI settings. */
const PERMISSIONS = {
  metadata: 'read',
  contents: 'write',
  pull_requests: 'write',
  issues: 'write',
  actions: 'read',
  checks: 'read',
  statuses: 'read',
};

/** The page the manifest is submitted to: for a personal account or for an organization. */
export const appFormUrl = (host: string, org: string | undefined, state: string) =>
  `https://${host}${org ? `/organizations/${encodeURIComponent(org)}` : ''}/settings/apps/new?state=${encodeURIComponent(state)}`;

export function appManifest(o: { name: string; back: string }): string {
  return JSON.stringify({
    name: o.name,
    url: 'https://github.com',
    redirect_url: o.back,
    description: tr`Team Harness: reads code and opens pull requests in the repositories it is installed on`,
    public: false,
    // The service receives no webhooks. The address is required, but nothing is sent there while it is off.
    hook_attributes: { url: 'https://example.com', active: false },
    default_events: [],
    default_permissions: PERMISSIONS,
  });
}

export interface CreatedApp {
  id: string;
  /** The private key (PEM). */
  pem: string;
  /** The app's page; followed by /installations/new it lets you choose the repositories to install it on. */
  page: string;
}

/** The code works only once, within an hour. */
export async function claimApp(host: string, code: string): Promise<CreatedApp> {
  const api = host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
  const r = await fetch(`${api}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20_000),
  });
  const v = (await r.json().catch(() => ({}))) as { id?: number; pem?: string; html_url?: string; message?: string };
  if (!r.ok || !v.id || !v.pem || !v.html_url) {
    throw new Error(
      tr`GitHub did not return the private key of the app (${r.status}${v.message ? tr`, ${v.message}` : ''}). Create it again.`,
    );
  }
  return { id: String(v.id), pem: v.pem.trim(), page: v.html_url };
}

/**
 * The repositories the app is installed on: all count as writable, since the permissions are settled in the manifest.
 */
export const asRepos = (names: string[]): RepoInfo[] => names.map((name) => ({ name, isPrivate: true, canPush: true }));
