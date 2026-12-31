// Built-in presets for code hosting (D-45): which APIs of each platform can be used and which segment holds the
// resource name. This is data; no platform name appears in the gateway's decisions.
// Only what is allowed is listed: APIs that return secrets, issue credentials, change members or settings, or have the
// resource in the body are not here (D-54).
// The APIs come from the official documentation of each platform: GitHub was checked against its OpenAPI description;
// GitLab and Gitee were not tested on real instances.

import { tr } from '../lang/index.ts';
import { parseSystem, type Route, type SystemConfig } from './systems.ts';

/** One row: the path after the repository address, allowed parameters, methods (GET if not given). */
type Row = [path: string, query?: string, method?: string];

const PAGE = 'page per_page';

// This table is only used with fixed tokens; with a GitHub App the token only covers the one repository, so everything
// under it passes (match.ts).
// The first matching row counts, so literal ones (/pulls/comments) go before numbered ones (/pulls/:number).
const GITHUB: Row[] = [
  [''],
  ['/pulls', `state head base sort direction ${PAGE}`, 'GET POST'],
  ['/pulls/comments', `since sort direction ${PAGE}`],
  ['/pulls/comments/:id', '', 'GET PATCH DELETE'],
  ['/pulls/:number', '', 'GET PATCH'],
  ['/pulls/:number/files', PAGE],
  ['/pulls/:number/commits', PAGE],
  ['/pulls/:number/reviews', PAGE, 'GET POST'],
  ['/pulls/:number/reviews/:id', '', 'GET PUT DELETE'],
  ['/pulls/:number/reviews/:id/comments', PAGE],
  ['/pulls/:number/reviews/:id/events', '', 'POST'],
  ['/pulls/:number/reviews/:id/dismissals', '', 'PUT'],
  ['/pulls/:number/comments', `since sort direction ${PAGE}`, 'GET POST'],
  ['/pulls/:number/comments/:id/replies', '', 'POST'],
  ['/pulls/:number/merge', '', 'GET PUT'],
  ['/pulls/:number/update-branch', '', 'PUT'],
  ['/pulls/:number/requested_reviewers', '', 'GET POST DELETE'],
  ['/issues', `state labels assignee creator milestone since sort direction ${PAGE}`, 'GET POST'],
  ['/issues/comments', `since sort direction ${PAGE}`],
  ['/issues/comments/:id', '', 'GET PATCH DELETE'],
  ['/issues/:number', '', 'GET PATCH'],
  ['/issues/:number/comments', `since ${PAGE}`, 'GET POST'],
  ['/issues/:number/labels', PAGE, 'GET POST PUT DELETE'],
  ['/issues/:number/labels/:name', '', 'DELETE'],
  ['/issues/:number/assignees', '', 'POST DELETE'],
  ['/issues/:number/timeline', PAGE],
  ['/issues/:number/events', PAGE],
  ['/labels', PAGE],
  ['/milestones', `state sort direction ${PAGE}`],
  ['/commits', `sha path author committer since until ${PAGE}`],
  ['/commits/:ref', PAGE],
  ['/commits/:ref/status', PAGE],
  ['/commits/:ref/statuses', PAGE],
  ['/commits/:ref/pulls', PAGE],
  ['/commits/:ref/comments', PAGE],
  ['/commits/:ref/check-runs', `check_name status filter app_id ${PAGE}`],
  ['/commits/:ref/check-suites', `check_name app_id ${PAGE}`],
  ['/check-runs/:id'],
  ['/check-runs/:id/annotations', PAGE],
  ['/compare/:range', PAGE],
  ['/contents', 'ref'],
  ['/contents/:path+', 'ref', 'GET PUT DELETE'],
  ['/readme', 'ref'],
  ['/tarball/:ref'],
  ['/zipball/:ref'],
  ['/git/trees/:ref', 'recursive'],
  ['/git/commits/:sha'],
  ['/git/blobs/:sha'],
  ['/git/tags/:sha'],
  ['/git/ref/:ref+'],
  ['/git/matching-refs/:ref+', PAGE],
  ['/git/refs', '', 'POST'],
  ['/git/refs/:ref+', '', 'PATCH DELETE'],
  ['/branches', `protected ${PAGE}`],
  ['/branches/:branch'],
  ['/tags', PAGE],
  ['/releases', PAGE],
  ['/releases/tags/:tag'],
  ['/releases/:id'],
  ['/releases/:id/assets', PAGE],
  ['/contributors', `anon ${PAGE}`],
  ['/languages'],
  ['/actions/workflows', PAGE],
  ['/actions/workflows/:id'],
  ['/actions/workflows/:id/runs', `actor branch event status created head_sha ${PAGE}`],
  ['/actions/runs', `actor branch event status created head_sha ${PAGE}`],
  ['/actions/runs/:id'],
  ['/actions/runs/:id/jobs', `filter ${PAGE}`],
  ['/actions/runs/:id/logs'],
  ['/actions/runs/:id/artifacts', `name ${PAGE}`],
  ['/actions/runs/:id/rerun', '', 'POST'],
  ['/actions/runs/:id/rerun-failed-jobs', '', 'POST'],
  ['/actions/jobs/:id'],
  ['/actions/jobs/:id/logs'],
];

const GITLAB: Row[] = [
  [''],
  ['/merge_requests', `state source_branch target_branch author_username order_by sort ${PAGE}`, 'GET POST'],
  ['/merge_requests/:iid', '', 'GET PUT'],
  ['/merge_requests/:iid/changes'],
  ['/merge_requests/:iid/diffs', PAGE],
  ['/merge_requests/:iid/commits', PAGE],
  ['/merge_requests/:iid/pipelines', PAGE],
  ['/merge_requests/:iid/notes', `order_by sort ${PAGE}`, 'GET POST'],
  ['/merge_requests/:iid/discussions', PAGE, 'GET POST'],
  ['/merge_requests/:iid/merge', '', 'PUT'],
  ['/issues', `state labels search order_by sort ${PAGE}`, 'GET POST'],
  ['/issues/:iid', '', 'GET PUT'],
  ['/issues/:iid/notes', `order_by sort ${PAGE}`, 'GET POST'],
  ['/pipelines', `ref sha status order_by sort ${PAGE}`],
  ['/pipelines/:id'],
  ['/pipelines/:id/jobs', `scope ${PAGE}`],
  ['/jobs/:id'],
  ['/jobs/:id/trace'],
  ['/repository/files/:file', 'ref'],
  ['/repository/files/:file/raw', 'ref'],
  ['/repository/tree', `path ref recursive ${PAGE}`],
  ['/repository/commits', `ref_name path since until ${PAGE}`],
  ['/repository/commits/:sha'],
  ['/repository/commits/:sha/diff', PAGE],
  ['/repository/compare', 'from to'],
  ['/repository/branches', `search ${PAGE}`],
  ['/repository/branches/:branch'],
  ['/repository/tags', PAGE],
  ['/labels', PAGE],
  ['/releases', PAGE],
];

// Gitee's new APIs for creating and editing issues have the repository in the body, where the gateway cannot see it, so
// only viewing and commenting are listed.
const GITEE: Row[] = [
  [''],
  ['/pulls', `state head base sort direction labels ${PAGE}`, 'GET POST'],
  ['/pulls/:number', '', 'GET PATCH'],
  ['/pulls/:number/files'],
  ['/pulls/:number/commits'],
  ['/pulls/:number/comments', PAGE, 'GET POST'],
  ['/pulls/:number/merge', '', 'GET PUT'],
  ['/pulls/:number/operate_logs', 'sort'],
  ['/issues', `state labels sort direction since assignee creator ${PAGE}`],
  ['/issues/:number'],
  ['/issues/:number/comments', `since ${PAGE}`, 'GET POST'],
  ['/labels'],
  ['/commits', `sha path author since until ${PAGE}`],
  ['/commits/:sha'],
  ['/compare/:range'],
  ['/contents/:path+', 'ref'],
  ['/readme', 'ref'],
  ['/git/trees/:sha', 'recursive'],
  ['/branches', PAGE],
  ['/branches/:branch'],
  ['/tags', PAGE],
  ['/releases', `direction ${PAGE}`],
  ['/releases/:id'],
];

function routes(rows: Row[], prefix: string, resource: string): Route[] {
  return rows.map(([path, query, method]) => ({
    path: `${prefix}${path}`,
    resource,
    ...(method ? { method: method.split(' ') } : {}),
    ...(query ? { query: query.split(' ') } : {}),
  }));
}

export const PRESETS = ['github', 'gitlab', 'gitee'] as const;
export type Preset = (typeof PRESETS)[number];

export interface PresetOptions {
  /** Self-hosted instances give their own host, internal ones also `IP:port`; the official site if not given. */
  hosts?: string[];
  resources: string[];
  sensitive?: string[];
  /**
   * The name of the credential for writing, the same as the platform by default; with a GitHub App the name of the
   * private key, github-app by default.
   */
  key?: string;
  readKey?: string;
  /** The App ID of the GitHub App. With it, no fixed credential is used. */
  appId?: string;
  /** The user name for git logins, needed for Gitee. */
  gitUser?: string;
}

const TWO_PART = ['/repos/{owner}/{repo}', '{owner}/{repo}'] as const;

function platform(kind: Preset, o: PresetOptions): Partial<SystemConfig> {
  const own = o.hosts?.length ? { hosts: o.hosts, git: '/' } : undefined;
  if (kind === 'github') {
    const site = own ? { ...own, api: '/api/v3' } : { hosts: ['github.com', 'api.github.com'], git: 'github.com/' };
    return { ...site, routes: routes(GITHUB, ...TWO_PART) };
  }
  if (kind === 'gitlab') {
    const auth = { header: 'private-token', prefix: '', gitUser: o.gitUser ?? 'oauth2' };
    const site = own ?? { hosts: ['gitlab.com'], git: '/' };
    return { ...site, api: '/api/v4', auth, routes: routes(GITLAB, '/projects/{repo}', '{repo}') };
  }
  if (!o.gitUser)
    throw new Error(
      tr`Connecting Gitee requires the login name of the account in --git-user, used for git fetch and push.`,
    );
  const site = own ?? { hosts: ['gitee.com'], git: '/' };
  return { ...site, api: '/api/v5', auth: { gitUser: o.gitUser }, routes: routes(GITEE, ...TWO_PART) };
}

/** Builds connection settings from a preset. */
export function presetSystem(kind: Preset, o: PresetOptions): SystemConfig {
  const { key, readKey, appId, resources, sensitive = [] } = o;
  if (appId && kind !== 'github') throw new Error(tr`--app-id is only for GitHub.`);
  if (appId && readKey)
    throw new Error(tr`A GitHub App issues both read and write tokens, so --read-key cannot be given.`);
  const how = appId
    ? {
        issue: { kind: 'github-app', id: appId, key: key ?? 'github-app' },
        graphql: o.hosts?.length ? '/api/graphql' : '/graphql',
        // gh uses it to turn on new features of the API; without it some fields are missing.
        headers: ['graphql-features'],
      }
    : { keys: { write: key ?? kind, ...(readKey ? { read: readKey } : {}) } };
  return parseSystem({ name: kind, ...platform(kind, o), ...how, resources, sensitive });
}
