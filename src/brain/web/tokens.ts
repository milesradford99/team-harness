// How to create an access token: instructions for each platform, with everything that can be filled in beforehand in
// the link.
import type { Preset } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { type Html, html, trHtml } from './html.ts';
import { out } from './ui.ts';

/** code reads and writes business repositories and submits PRs; harness only pushes to the Harness repository. */
export type TokenFor = 'code' | 'harness';
const NAME: Record<TokenFor, string> = { code: 'team-harness-code', harness: 'team-harness-shared' };

function githubLink(host: string, use: TokenFor): string {
  const q = new URLSearchParams({ name: NAME[use], description: 'Team Harness', expires_in: '90', contents: 'write' });
  if (use === 'code') {
    for (const [k, v] of Object.entries({ pull_requests: 'write', issues: 'write', actions: 'read', statuses: 'read' }))
      q.set(k, v);
  }
  return `https://${host}/settings/personal-access-tokens/new?${q}`;
}

export function tokenHelp(kind: Preset, host: string, use: TokenFor): Html {
  const only = use === 'harness' ? tr`the Harness repository` : tr`the repositories to connect`;
  if (kind === 'github') {
    return html`${trHtml`Open the ${out(githubLink(host, use), tr`page for creating a token`)}; the name and permissions are already filled in. If the repository belongs to an organization, change <b>Resource owner</b> to that organization. Under <b>Repository access</b> choose <b>Only select repositories</b> and select ${only}. Then click <b>Generate token</b> and copy the token, which starts with <code>github_pat_</code>.`}
<p class="soft small">${tr`The token is valid for 90 days; the admin console reminds you before it expires.`}</p>`;
  }
  if (kind === 'gitlab') {
    const scopes = use === 'code' ? 'api' : 'write_repository';
    const link = `https://${host}/-/user_settings/personal_access_tokens?name=${NAME[use]}&description=${encodeURIComponent('Team Harness')}&scopes=${scopes}`;
    return html`${trHtml`It is best to create a separate account for Team Harness that is only a member of ${only}, with the role Developer. With that account, open the ${out(link, tr`page for creating a token`)}; the name and scopes (<code>${scopes}</code>) are already filled in. Create the token and copy it; it starts with <code>glpat-</code>.`}
<p class="soft small">${tr`A personal access token can access all projects of its account, so do not use an administrator's or personal account.`}</p>`;
  }
  return html`${trHtml`It is best to create a separate account for Team Harness that is only a member of ${only}, with the role Developer. With that account, open the ${out(`https://${host}/profile/personal_access_tokens/new`, tr`page for creating a personal token`)}, select ${use === 'code' ? trHtml`<code>projects</code>, <code>pull_requests</code>, <code>issues</code>, <code>user_info</code>` : html`<code>projects</code>`}, submit and copy the token.`}
<p class="soft small">${tr`A personal token can access all repositories of its account, so do not use a personal account.`}</p>`;
}

/** Creates an empty repository on the platform. */
export function newRepoLink(kind: Preset, host: string): string {
  if (kind === 'github') {
    return `https://${host}/new?${new URLSearchParams({ name: 'team-harness-shared', visibility: 'private', description: tr`Team rules, skills and notes of Team Harness` })}`;
  }
  return `https://${host}/projects/new${kind === 'gitlab' ? '#blank_project' : ''}`;
}

/** Where to protect the main branch. */
export function protectHelp(kind: Preset | undefined, host: string, repo: string): Html {
  if (kind === 'github') {
    return trHtml`Open ${out(`https://${host}/${repo}/settings/rules/new?target=branch`, tr`the page for creating a branch rule`)}: enter a name, set <b>Enforcement status</b> to <b>Active</b>, add <b>Include default branch</b> under <b>Target branches</b>, select <b>Require a pull request before merging</b> and save.`;
  }
  if (kind === 'gitlab') {
    return trHtml`Open ${out(`https://${host}/${repo}/-/settings/repository`, tr`the repository settings`)}. Under <b>Protected branches</b>, set <b>Allowed to push and merge</b> of the main branch to <b>No one</b> and <b>Allowed to merge</b> to <b>Maintainers</b>.`;
  }
  return trHtml`In the repository settings of the code platform, make the main branch a protected branch that can only be changed through merge requests.`;
}
