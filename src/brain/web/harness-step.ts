// The Harness repository. A first installation keeps it on this machine automatically (setup-run.ts), and it is changed
// in the admin console later. On this machine (local-harness.ts) or on a code platform: explains the contents, how to
// create it and the token; initializes an empty repository automatically; and says how to protect the main branch if it
// is not.
import { type Check, harnessIsEmpty, parseSettings, seedHarness } from '../../config/index.ts';
import { type Preset, SITES, tokenExpiry } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { checkHarness } from '../doctor.ts';
import { harnessToken } from '../state.ts';
import { type Act, change, type Part, type Screen, settingsOf, type View, type Visit, type Web } from './context.ts';
import { after } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { isLocal, localDone, localPage, moveOut, operator } from './local-harness.ts';
import {
  HARNESS_NAME,
  installPage,
  kindOf,
  PLATFORM_NAMES,
  type Plan,
  planOf,
  platformOf,
  reach,
  systemsOf,
} from './repos.ts';
import { newRepoLink, protectHelp, tokenHelp } from './tokens.ts';
import { alert, aside, button, checks, field, form, head, later, more, next, out, row, rows, sheet } from './ui.ts';

const inside = (how: string) =>
  more(
    tr`What is in the repository`,
    rows([
      row({
        title: html`<code>AGENTS.md</code>`,
        note: tr`Team rules, which apply to all threads. ${how}`,
      }),
      row({
        title: html`<code>skills/</code>`,
        note: tr`Skills, which describe the steps of particular work, such as releasing a version or going through logs; loaded when needed.`,
      }),
      row({
        title: html`<code>${tr`memory branch`}</code>`,
        note: tr`Notes agents collect while working, written automatically; you can view and delete them at any time.`,
      }),
    ]),
  );

const INSIDE = inside(tr`Changed through PRs; applies to new threads once merged.`);
const INSIDE_LOCAL = inside(
  tr`Changed on this page, or by an agent with the approval of an admin; applies to new threads.`,
);

/**
 * Recognizes the platform from the address if possible; `owner/repo` is completed with the platform that is connected.
 */
function fullUrl(text: string, kind: Preset, host: string): string {
  if (/^https?:\/\//.test(text)) return text.replace(/\/+$/, '');
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(text);
  const path = (ssh?.[2] ?? text).replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return `https://${ssh?.[1] || host || SITES[kind]}/${path}.git`;
}

const siteOfUrl = (url: string) => {
  const u = new URL(url);
  return { host: u.host, repo: u.pathname.replace(/^\/|\.git$/g, '') };
};

const HERE = 'local';

/** First choose where to keep it. Without a connected code platform, this machine is recommended. */
function choose(on: string): Html {
  const all = [[HERE, tr`This machine`], ...Object.entries(PLATFORM_NAMES)];
  return html`${head(tr`Set up the Harness repository`, tr`It keeps the team's rules, skills and notes, is maintained by the whole team and applies to all tasks. It can be kept on this machine or on a code platform.`)}<nav class="pick" aria-label="${tr`Where to keep it`}">${all.map(([id, name]) => html`<a href="guide/harness?on=${id}"${id === on && html` aria-current="true"`}>${name}</a>`)}</nav>`;
}

async function fillPage(w: Web, { q, keep }: Visit): Promise<Html> {
  const connected = platformOf(systemsOf(w).find((s) => s.git)?.name);
  const chosen = keep.on ?? q.get('on');
  // If it is already on this machine, "Change" means moving it out.
  const here = isLocal(settingsOf(w)?.harness);
  const back = here && aside(html`<a href="guide/harness">${tr`Back`}</a>`);
  if (chosen === HERE || (!chosen && !connected && !here))
    return html`${choose(HERE)}${localPage(w, INSIDE_LOCAL)}${back}`;
  const kind = platformOf(chosen) ?? connected ?? 'github';
  const plan: Plan | undefined = planOf(w, kind);
  const host = plan?.host ?? SITES[kind];
  const known = plan ? await reach(w, plan).catch(() => undefined) : undefined;
  const names = known?.repos.map((r) => r.name) ?? [];
  const guess = names.find((n) => HARNESS_NAME.test(n));
  const token = plan?.app
    ? html`<li><p>${trHtml`${out(installPage(plan), tr`Install the GitHub App in this repository`)}; no separate token is needed.`}</p>${more(tr`Use an access token instead`, field('token', tr`Access token`, { secret: true }), tokenHelp(kind, host, 'harness'))}</li>`
    : html`<li>${tokenHelp(kind, host, 'harness')}${field('token', tr`Access token`, { secret: true, required: true, placeholder: tr`Paste the access token`, hint: tr`Use a separate token. Only the service uses it, and agents in the sandbox cannot read it.` })}</li>`;
  return html`${choose(kind)}
${sheet(
  form(
    'harness-save',
    tr`Connecting`,
    html`<input type="hidden" name="on" value="${kind}"><input type="hidden" name="host" value="${host}"><ol class="steps">
<li>${trHtml`${out(newRepoLink(kind, host), tr`Create an empty private repository`)}, for example named <code>team-harness-shared</code>, without any of the options for initializing it. Skip this if you already have a repository.`}</li>
${token}
<li>${field('url', tr`Repository`, { value: keep.url ?? q.get('url') ?? guess, choices: names, placeholder: 'acme/team-harness-shared', required: true, hint: tr`The address of the repository, or "organization/repository". ${here ? tr`Choose an empty repository; the rules, skills, notes and history on this machine are moved there.` : tr`An empty repository is initialized automatically.`}` })}</li></ol>
<div class="end">${button(tr`Connect and continue`)}</div>`,
  ),
  INSIDE,
)}
${back}`;
}

function donePage(w: Web, url: string): Html {
  const { host, repo } = siteOfUrl(url);
  return html`${head(tr`The Harness repository is set up`, html`${out(url.replace(/\.git$/, ''), repo)}`)}
${sheet(later('harness-checks', tr`Checking the access and the protection of the main branch`))}
${sheet(html`<h2>${tr`Write the team rules`}</h2><p>${trHtml`View and change the team rules in ${out(`https://${host}/${repo}`, 'AGENTS.md')}. A new repository already contains general working agreements; add what agents cannot find out by themselves, such as what each repository is for and the terms of your business.`}</p>`, INSIDE)}
${next(after(w, 'harness'), tr`Next`)}${aside(html`<a href="guide/harness?change=1">${tr`Change the repository or the token`}</a>`)}`;
}

export const harnessStep: View = async (w, v): Promise<Screen> => {
  const url = settingsOf(w)?.harness;
  const stay = url && !v.q.has('change') && !v.q.has('on');
  const body = !stay ? await fillPage(w, v) : isLocal(url) ? await localDone(w, v, INSIDE_LOCAL) : donePage(w, url);
  return { title: tr`Harness repository`, at: 'guide/harness', body };
};

export const harnessChecks: Part = async (w) => {
  const s = settingsOf(w);
  if (!s?.harness) return html``;
  const list = await checkHarness(w.state, s);
  if (isLocal(s.harness)) return checks(list);
  const { host, repo } = siteOfUrl(s.harness);
  const unsafe = (c: Check) => c.level === 'warn' && /保护|管理员|protected/.test(c.text);
  return html`${checks(list.map((c) => (unsafe(c) ? { level: c.level, text: c.text } : c)))}
${list.some(unsafe) && alert('warn', html`${trHtml`<b>Enable branch protection for the main branch.</b> Team Harness can push branches to this repository. While the main branch is not protected, team rules may be changed without a review.`}<p>${protectHelp(kindOf(w, host), host, repo)}</p>`)}`;
};

export const saveHarness: Act = async (w, f) => {
  const { state } = w;
  const kind = platformOf(f.get('on')) ?? 'github';
  const keep = f.keep('url', 'on');
  const url = fullUrl(f.get('url'), kind, f.get('host'));
  // Stops a wrong address right here instead of only saying so when it is saved.
  parseSettings({ channel: 'terminal', direct: {}, harness: url });
  const old = state.secrets.get('harness');
  if (f.get('token')) state.secrets.set({ name: 'harness' }, f.get('token'));
  // Only written to the configuration once it can be reached: otherwise the service could not use it and the next start
  // would fail too.
  const undo = (why: string) => {
    if (old) state.secrets.set({ name: 'harness' }, old);
    else state.secrets.remove('harness');
    return { go: `guide/harness?on=${kind}`, bad: why, keep };
  };
  const done = async (good: string) => {
    const token = f.get('token');
    const { host } = new URL(url);
    const expires = token && (await tokenExpiry(kindOf(w, host) ?? kind, host, token).catch(() => undefined));
    if (expires) state.secrets.set({ name: 'harness', expires }, token);
    change(w, { harness: url });
    return { go: 'guide/harness', good };
  };
  const repo = { dataDir: state.dataDir, url, token: harnessToken(state, url) };
  try {
    if (await harnessIsEmpty(repo)) {
      if (await moveOut(w, url, await repo.token()))
        return done(
          tr`The Harness repository on this machine was moved to the code platform with its contents and history.`,
        );
      await seedHarness(repo, operator());
      return done(tr`The Harness repository was initialized with the team rules, an explanation and the plugin list.`);
    }
  } catch (e) {
    return undo(
      tr`Cannot connect to ${url}. Check the name of the repository and whether the token has write access to it. The platform returned: ${(e as Error).message}`,
    );
  }
  const settings = { ...(settingsOf(w) ?? { channel: 'terminal' as const }), harness: url };
  const [reachable] = await checkHarness(state, settings);
  if (reachable?.level === 'fail') return undo(reachable.text);
  const left = isLocal(settingsOf(w)?.harness)
    ? tr`This repository already has contents, so the rules and notes on this machine were not moved. They stay here, and you can switch back at any time.`
    : '';
  return done(tr`The Harness repository is connected; its contents were not changed. ${left}`);
};
