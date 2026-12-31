// Connects a code platform; done in the admin console after installation. For GitHub an App is created with one click
// (which issues a temporary token limited to the repository each time); the other platforms use an access token. Then
// the repositories are chosen from a list.
import { randomBytes } from 'node:crypto';
import { appFormUrl, appManifest, claimApp, type Preset, SITES, tokenExpiry } from '../../gateway/index.ts';
import { plural, tr } from '../../lang/index.ts';
import { usesOwnLogin } from '../own-repos.ts';
import {
  type Act,
  hasSandboxed,
  type Part,
  type Reply,
  type Screen,
  type View,
  type Visit,
  type Web,
} from './context.ts';
import { after } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { connectOwn, ownReposPage } from './own-repos.ts';
import {
  connectRepos,
  dropPlan,
  HARNESS_NAME,
  installPage,
  PLATFORM_NAMES,
  type Plan,
  planOf,
  platformOf,
  reach,
  saveAppKey,
  savePlan,
  systemsOf,
} from './repos.ts';
import { tokenHelp } from './tokens.ts';
import { alert, aside, button, field, form, head, more, next, out, poll, press, sheet, waiting } from './ui.ts';

const HOST = /^[a-z0-9.-]+(:\d+)?$/;

const chooser = (picked: Preset) =>
  html`<nav class="pick" aria-label="${tr`Code platform`}">${Object.entries(PLATFORM_NAMES).map(([id, name]) => html`<a href="guide/code?on=${id}"${id === picked && html` aria-current="true"`}>${name}<small>${id === 'github' ? tr`Create an App with one click` : tr`Access token`}</small></a>`)}</nav>`;

const title = (w: Web) =>
  head(
    tr`Connect a code platform`,
    !hasSandboxed(w)
      ? tr`Choose the repositories you need; every thread gets the code ready. Direct mode has no approvals, so authorized members can read and write.`
      : tr`Choose the repositories agents may access. Enabled groups can read them; writing needs access of the requester or an approval.`,
  );

/** Self-hosted: opening this page again with the domain makes the links below point to your own platform. */
const ownSite = (kind: Preset, host: string, by = '') =>
  more(
    tr`Use a self-hosted server`,
    html`<form action="guide/code"><input type="hidden" name="on" value="${kind}">${by && html`<input type="hidden" name="by" value="${by}">`}${field('host', tr`Domain`, { value: host === SITES[kind] ? '' : host, placeholder: 'git.corp.example' })}<div class="end">${button(tr`Use this domain`, 'quiet mini')}</div></form>`,
  );

function appPage(w: Web, { q, origin }: Visit, host: string): Html {
  const org = (q.get('org') ?? '').trim();
  const state = randomBytes(18).toString('base64url');
  w.github = { state, host };
  const name = `team-harness-${randomBytes(3).toString('hex')}`;
  const manifest = appManifest({ name, back: `${origin}/back/${state}` });
  const go = html`<form method="post" action="${appFormUrl(host, org || undefined, state)}"><input type="hidden" name="manifest" value="${manifest}"><div class="end">${button(org ? tr`Create a GitHub App in ${org}` : tr`Create a GitHub App`)}</div></form>`;
  return sheet(
    html`<h2>${tr`Create a GitHub App`}</h2><p>${trHtml`The permissions are filled in already. After you click <b>Create GitHub App</b> on GitHub you come back to this page and the private key is saved.`}</p>
<p class="soft small">${tr`A GitHub App only issues tokens that are valid for 1 hour and limited to the repository in use, and it cannot change the CI configuration.`}</p>`,
    go,
    more(
      org ? tr`Change the organization` : tr`The repositories belong to an organization`,
      html`<form action="guide/code"><input type="hidden" name="on" value="github"><input type="hidden" name="host" value="${host}">${field('org', tr`Organization name`, { value: org, placeholder: 'acme', hint: tr`The part after github.com/. Leave it empty to create the App under your own account. You need to be an owner of the organization or have the right to manage its Apps.` })}<div class="end">${button(tr`OK`, 'quiet mini')}</div></form>`,
    ),
    ownSite('github', host),
  );
}

function tokenPage(kind: Preset, host: string, keep: Record<string, string>): Html {
  const intranet = host !== SITES[kind];
  return sheet(
    form(
      'code-token',
      tr`Reading the list of repositories`,
      html`<input type="hidden" name="on" value="${kind}"><input type="hidden" name="host" value="${host}"><ol class="steps"><li>${tokenHelp(kind, host, 'code')}</li>
<li>${field('token', tr`Access token`, { secret: true, required: true, placeholder: tr`Paste the access token` })}
${intranet && field('address', tr`Internal address`, { value: keep.address, placeholder: '10.0.0.5:443', hint: tr`Required if the domain resolves to an internal address; leave it empty if it is reachable from the internet.` })}</li></ol>
<div class="end">${button(tr`Read the list of repositories`)}</div>`,
    ),
    ownSite(kind, host, 'token'),
  );
}

/** The credential is ready: lists the repositories to choose from. */
async function reposPage(w: Web, p: Plan, again: boolean): Promise<Html> {
  let repos: Awaited<ReturnType<typeof reach>>['repos'];
  let chosen: string[] | undefined;
  try {
    ({ repos, chosen } = await reach(w, p, again));
  } catch (e) {
    return html`${alert('bad', (e as Error).message)}${sheet(html`<p>${tr`Check the network and retry, or change the credential.`}</p><div class="end">${trHtml`<a class="btn" href="guide/code?on=${p.kind}&again=1">Retry</a>${press('code-redo', tr`Change the credential`, { kind: 'quiet', with: { on: p.kind } })}`}</div>`)}`;
  }
  const install =
    p.app &&
    out(
      installPage(p),
      repos.length ? tr`Add repositories on GitHub` : tr`Choose repositories on GitHub`,
      repos.length ? '' : 'btn',
    );
  if (!repos.length) {
    return p.app
      ? sheet(
          html`<h2>${tr`Choose repositories for the GitHub App`}</h2><p>${trHtml`On GitHub choose <b>Only select repositories</b>, select the repositories to connect and click <b>Install</b>. If you already have a Harness repository, select it as well, and the next step needs no token.`}</p><div class="end">${install}</div>`,
          poll('code-installed', waiting(tr`Waiting for the installation on GitHub`), 4000),
        )
      : sheet(
          html`<p>${tr`This token has access to no repositories. Check which repositories the token covers and whether the account is a member of the project.`}</p><div class="end">${press('code-redo', tr`Change the token`, { with: { on: p.kind } })}</div>`,
        );
  }
  const old = systemsOf(w).find((s) => s.name === p.kind);
  // When connecting for the first time, those selected on GitHub are selected here too. The one for the Harness is not
  // a business repository and is connected in the next step.
  const ready = old ? [] : (chosen ?? []).filter((r) => !HARNESS_NAME.test(r));
  const has = (list: string[] | undefined, name: string) => !!list?.some((r) => r.toLowerCase() === name.toLowerCase());
  const line = (r: (typeof repos)[number]) => {
    const secret = has(old?.sensitive, r.name);
    return html`<li><label class="tick"><input type="checkbox" name="repo" value="${r.name}"${(has(old?.resources, r.name) || secret || ready.includes(r.name)) && html` checked`}><span>${r.name}${!r.canPush && html` <span class="soft small">${tr`Read-only`}</span>`}</span></label><label class="tick r small soft"><input type="checkbox" name="sensitive" value="${r.name}"${secret && html` checked`}>${tr`Sensitive`}</label></li>`;
  };
  const groups = [...(old?.resources ?? [])].filter((r) => r.endsWith('/*')).join(' ');
  return sheet(
    html`<h2>${tr`Choose the repositories to connect`}</h2><p class="soft">${trHtml`Repositories marked <b>Sensitive</b> can only be read by the groups named; the others by all enabled groups. ${ready.length > 0 && tr`The repositories you chose on GitHub are already selected, except those with harness in their name.`}`}</p>`,
    form(
      'code-connect',
      tr`Connecting them`,
      html`<input type="hidden" name="on" value="${p.kind}">${repos.length > 8 && html`<input type="search" data-filter=".list li" placeholder="${tr`Search repositories`}" aria-label="${tr`Search repositories`}">`}
<ul class="list">${repos.map(line)}</ul>
${more(tr`Connect whole groups, including repositories created later`, field('groups', tr`Repository groups`, { value: groups, placeholder: 'acme/* shop/*', hint: tr`Separate several groups with spaces. Mark the sensitive repositories in them one by one above.` }))}
<div class="end">${button(tr`Connect the selected repositories`)}</div>`,
    ),
    html`<p class="aside">${trHtml`${install}<a href="guide/code?on=${p.kind}&again=1">Refresh the list</a>`}</p>`,
  );
}

/** The links for connecting in another way. */
function others(w: Web, kind: Preset, host: string, by: string, { plan, own }: { plan: boolean; own: boolean }) {
  const to = (way: string, label: string) => html`<a href="guide/code?on=${kind}&by=${way}&host=${host}">${label}</a>`;
  if (own) return [to('token', tr`Enter a credential instead`)];
  const app = kind === 'github' && !plan;
  return [
    app &&
      (by === 'token'
        ? to('app', tr`Create an App with one click instead`)
        : to('token', tr`Use an access token instead`)),
    !hasSandboxed(w) && to('machine', tr`Use this machine's git login`),
    plan && press('code-redo', tr`Change the credential`, { kind: 'text mini', with: { on: kind } }),
  ];
}

export const codeStep: View = async (w, v): Promise<Screen | undefined> => {
  const { q, keep } = v;
  const connected = systemsOf(w)
    .filter((s) => s.git)
    .map((s) => s.name);
  const kind = platformOf(q.get('on')) ?? platformOf(connected[0]) ?? 'github';
  const plan = planOf(w, kind);
  const old = systemsOf(w).find((s) => s.name === kind);
  const host = (q.get('host') ?? '').trim().toLowerCase() || plan?.host || old?.hosts[0] || SITES[kind];
  if (!HOST.test(host)) return codeStep(w, { ...v, q: new URLSearchParams({ on: kind }) });
  let main: Html;
  const own = !hasSandboxed(w) && (q.get('by') === 'machine' || (!q.has('by') && !plan && !!old && usesOwnLogin(old)));
  if (own) main = ownReposPage(w, kind, host, keep);
  else if (plan && plan.host === host) main = await reposPage(w, plan, q.has('again'));
  else if (kind === 'github' && q.get('by') !== 'token') main = appPage(w, v, host);
  else main = tokenPage(kind, host, keep);
  return {
    title: tr`Code platform`,
    at: 'guide/code',
    ...(host === SITES[kind] ? {} : { formTo: host }),
    body: html`${title(w)}${chooser(kind)}${main}${connected.length ? next(after(w, 'code'), tr`Next`) : ''}${aside(...others(w, kind, host, q.get('by') ?? '', { plan: !!plan, own }).filter(Boolean), connected.length > 0 && html`<span>${trHtml`Connected: ${connected.join(tr`, `)}`}</span>`)}`,
  };
};

/** Whether it has been installed on GitHub. */
export const codeInstalled: Part = async (w) => {
  const plan = planOf(w, 'github');
  const got = plan && (await reach(w, plan, true).catch(() => undefined));
  return !plan || got?.repos.length
    ? { go: 'guide/code?on=github' }
    : waiting(tr`Waiting for the installation on GitHub`);
};

/** GitHub has created the App and redirects back with a one-time code. */
export async function backFromGitHub(w: Web, state: string, q: URLSearchParams): Promise<Reply | undefined> {
  const job = w.github;
  const go = 'guide/code?on=github';
  if (!job || job.state !== state || q.get('state') !== state) return undefined;
  w.github = undefined;
  try {
    const app = await claimApp(job.host, q.get('code') ?? '');
    saveAppKey(w, app.pem);
    savePlan(w, { kind: 'github', host: job.host, app: { id: app.id, page: app.page } });
    return { go, good: tr`The GitHub App was created and its private key saved on this machine.` };
  } catch (e) {
    return { go, bad: (e as Error).message };
  }
}

export const codeActs: Record<string, Act> = {
  'code-own': connectOwn,
  'code-token': async (w, f) => {
    const kind = platformOf(f.get('on')) ?? 'gitlab';
    const host = f.get('host') || SITES[kind];
    const go = `guide/code?on=${kind}&by=token&host=${host}`;
    const keep = f.keep('address');
    const token = f.get('token');
    w.state.secrets.set({ name: kind }, token);
    const plan: Plan = { kind, host, ...(f.get('address') ? { address: f.get('address') } : {}) };
    try {
      const { login } = await reach(w, plan, true);
      const got = w.reachable.get(kind);
      const expires = await tokenExpiry(kind, host, token);
      if (expires) w.state.secrets.set({ name: kind, expires }, token);
      savePlan(w, { ...plan, login });
      if (got) w.reachable.set(kind, got);
    } catch (e) {
      return { go, bad: (e as Error).message, keep };
    }
    return { go: `guide/code?on=${kind}` };
  },
  'code-connect': (w, f) => {
    const kind = platformOf(f.get('on')) ?? 'github';
    const plan = planOf(w, kind);
    if (!plan) return { go: `guide/code?on=${kind}`, bad: tr`Connect a code platform first.` };
    const sensitive = f.all('sensitive');
    const groups = f
      .get('groups')
      .split(/[\s,，]+/)
      .filter(Boolean);
    const plain = [...new Set([...f.all('repo').filter((r) => !sensitive.includes(r)), ...groups])];
    if (!plain.length && !sensitive.length) return { bad: tr`Choose at least one repository.` };
    connectRepos(w, plan, plain, sensitive);
    return {
      go: after(w, 'code'),
      good: tr`Connected ${plain.length + sensitive.length} ${plural(plain.length + sensitive.length, 'repository or group', 'repositories or groups')} on ${PLATFORM_NAMES[kind]}, effective immediately.`,
    };
  },
  'code-redo': (w, f) => {
    const kind = platformOf(f.get('on')) ?? 'github';
    dropPlan(w, kind);
    return { go: `guide/code?on=${kind}` };
  },
};
