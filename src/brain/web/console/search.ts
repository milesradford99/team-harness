// Search, for when you do not know which page something is on. Finds what you want to do, other words for it and names;
// only pages and names, not the content of tasks, which is filtered under "Task records".

import { tr } from '../../../lang/index.ts';
import { ToolStore } from '../../../tools/index.ts';
import { accountsOf } from '../accounts.ts';
import { botsOf, botTitle } from '../bots.ts';
import type { Screen, View, Web } from '../context.ts';
import { FIRST, historyOf, isGroup, membersOf, resourcesOf } from '../data.ts';
import { html, trHtml } from '../html.ts';
import { PLATFORM_NAMES, platformOf, systemsOf } from '../repos.ts';
import { row, rows } from '../ui.ts';
import { itemOf } from './nav.ts';
import { card, empty } from './parts.ts';

interface Found {
  title: string;
  href: string;
  /** Other words that also count but are not shown. */
  also?: string;
  /** Shown below the name. For things to do it is left out and taken from the menu on the left by the address. */
  where?: string;
}

/** Things to do. Other words people may use are in also; the names in the menu need not be repeated. */
const THINGS: Found[] = [
  { title: tr`Tutorial`, href: 'tour', also: tr`getting started guide how to use help example learn` },
  { title: tr`See what needs attention`, href: '', also: tr`home approvals problems expiring reminders` },
  { title: tr`Restart or start the service`, href: 'status', also: tr`stop the service restart` },
  { title: tr`Uninstall`, href: 'status', also: tr`remove delete all data clean up` },
  { title: tr`Update, roll back or try out a version`, href: 'version', also: tr`upgrade new version branch PR` },
  {
    title: tr`Check the configuration and view the log`,
    href: 'status',
    also: tr`system status self-check doctor errors logs`,
  },
  {
    title: tr`See what goes wrong and have a bot analyze it`,
    href: 'status#problems',
    also: tr`runtime problems errors failures bug report issue automatic fix`,
  },
  { title: tr`Change the general settings`, href: 'system', also: tr`basic configuration data directory config file` },
  { title: tr`Switch the language`, href: 'system', also: tr`Chinese English translation` },
  { title: tr`Change the time zone`, href: 'system', also: tr`time clock hours UTC daylight saving` },
  { title: tr`Harness repository`, href: 'guide/harness', also: tr`rules skills notes AGENTS.md` },
  { title: tr`Show answers as they are written`, href: 'system', also: tr`Feishu messages streaming API calls` },
  { title: tr`Connect members' computers`, href: 'computers', also: tr`devices pairing Mac Windows` },
  {
    title: tr`Enable the task page`,
    href: 'task-page',
    also: tr`phone mobile page computer device iPhone Android to do got it /tasks`,
  },
  { title: tr`View and replace all credentials`, href: 'keys', also: tr`token secret API Key expiry private key` },
  {
    title: tr`View the prompts an agent receives`,
    href: 'prompts',
    also: tr`system prompt tool descriptions skills context size tokens`,
  },
  { title: tr`Add a bot`, href: 'bots/add', also: tr`Feishu app new create` },
  {
    title: tr`Change the model, account and agent of a bot`,
    href: 'bots',
    also: tr`switch Claude Pi Antigravity rename thinking effort connect`,
  },
  { title: tr`Switch between sandbox and direct mode`, href: 'bots', also: tr`mode advanced settings connect` },
  {
    title: tr`Whether bots can use the tools of the Claude account`,
    href: 'bots',
    also: tr`advanced settings connectors claude.ai Notion Figma MCP`,
  },
  { title: tr`Use another Feishu app`, href: 'guide/feishu', also: tr`App Secret permissions connect change` },
  { title: tr`Network line`, href: 'guide/line', also: tr`VPN ISP proxy exit network connect` },
  {
    title: tr`Add an account or sign in again`,
    href: 'accounts',
    also: tr`change login Claude account Google account API Key`,
  },
  { title: tr`Set admins and authorize members`, href: 'people', also: tr`add permissions roles access control` },
  { title: tr`Enable or disable groups`, href: 'groups', also: tr`group create add invite` },
  {
    title: tr`Find out why a member cannot use it`,
    href: 'why',
    also: tr`reason bot no answer no response does not work not responding not replying failed permission`,
  },
  {
    title: tr`Add a tool or business system`,
    href: 'connections/add',
    also: tr`connect database documents monitoring MCP Notion sign in authorization`,
  },
  {
    title: tr`Sign in to websites such as Xiaohongshu`,
    href: 'connections',
    also: tr`website login Douyin Zhihu Bilibili Weibo browser captcha scan QR code opencli`,
  },
  { title: tr`Most denied requests`, href: 'connections', also: tr`blocked refused denied connect` },
  { title: tr`Connect repositories`, href: 'guide/code', also: tr`add GitHub GitLab Gitee code platform token` },
  { title: tr`Access to repositories and their levels`, href: 'repos', also: tr`sensitive business owner read write` },
  { title: tr`Task records`, href: 'sessions', also: tr`activity conversation sessions failed take over` },
  {
    title: tr`Pause or delete a scheduled task`,
    href: 'schedules',
    also: tr`run automatically every day recurring cron activity`,
  },
  { title: tr`Run a scheduled task now`, href: 'schedules', also: tr`trigger by hand execute catch up missed` },
  {
    title: tr`Change the bot and model of a scheduled task`,
    href: 'schedules',
    also: tr`choose switch thinking effort`,
  },
  { title: tr`Move a scheduled task to the team group`, href: 'schedules', also: tr`shared group where it runs` },
  {
    title: tr`View and stop background tasks`,
    href: 'background',
    also: tr`long command web service page preview port address process log expiry internal network systemd`,
  },
  { title: tr`Approval records`, href: 'approvals', also: tr`activity approve request write` },
  { title: tr`Usage and cost`, href: 'usage', also: tr`activity tokens price spending` },
  { title: tr`Records of access changes`, href: 'changes', also: tr`change history audit log` },
];

/** Where this address is in the menu on the left; for ones like `bots/add` the part before the slash counts. */
const placeOf = (href: string) => (itemOf(href) ?? itemOf(href.split('/')[0] ?? ''))?.name ?? '';

/** What has a name: bots, accounts, members, groups, repositories, systems and tools. */
function named(w: Web): Found[] {
  const id = encodeURIComponent;
  const groups = historyOf(w)
    .known()
    .filter((k) => isGroup(k.key));
  return [
    ...botsOf(w).map((b) => ({ title: botTitle(w, b.id), where: tr`Bots`, href: `bots/${b.id ?? FIRST}` })),
    ...Object.entries(accountsOf(w)).map(([k, a]) => ({
      title: a.name,
      where: tr`Model accounts`,
      href: `accounts/${k}`,
    })),
    ...membersOf(w).map((m) => ({ title: m.name, where: tr`Members`, href: `people/${id(m.key)}` })),
    ...groups.map((g) => ({ title: g.name, where: tr`Groups`, href: `groups/${id(g.key)}` })),
    ...systemsOf(w).map((s) => {
      const kind = platformOf(s.name);
      return {
        title: kind ? PLATFORM_NAMES[kind] : s.name,
        where: tr`External tools`,
        href: `systems/${s.name}`,
        also: s.about ?? '',
      };
    }),
    ...new ToolStore(w.state.db).list().map(({ tool: t }) => ({
      ...{ title: t.name, where: tr`External tools`, href: `tools/${t.name}`, also: t.description },
    })),
    ...resourcesOf(w).map((r) => ({ title: r.name, where: tr`Repository, ${r.system}`, href: `repos/${id(r.id)}` })),
  ];
}

/**
 * Words written together are found as well by taking them apart, from left to right with the longest match each time.
 * At most one part may be a single character, or everything would match.
 */
function covers(word: string, texts: string): boolean {
  let singles = 0;
  for (let at = 0; at < word.length; ) {
    let end = word.length;
    while (end > at && !texts.includes(word.slice(at, end))) end--;
    // English words are not taken apart.
    if (end === at || /[a-z0-9]{2}/.test(word.slice(end - 1, end + 1))) return false;
    if (end - at === 1 && ++singles > 1) return false;
    at = end;
  }
  return word.length > singles || word.length === 1;
}

/** Every word has to match; those that match by name come first, those only by other words after them. */
function rank({ title, also = '', where = '' }: Found, words: string[]): number {
  const [name, rest] = [title.toLowerCase(), `${title}\n${where}\n${also}`.toLowerCase()];
  if (name === words.join(' ')) return 5;
  if (words.every((x) => name.startsWith(x))) return 4;
  if (words.every((x) => name.includes(x))) return 3;
  if (words.every((x) => rest.includes(x))) return 2;
  return words.every((x) => covers(x, rest)) ? 1 : 0;
}

/** Fits on one page; more than that means the search was not specific enough, so ask for more. */
const SHOWN = 30;

export const searchPage: View = (w, { q }): Screen => {
  const asked = q.get('q')?.trim() ?? '';
  const words = asked.toLowerCase().split(/\s+/).filter(Boolean);
  const things = THINGS.map((f) => ({ ...f, where: placeOf(f.href) }));
  const all = words.length ? [...things, ...named(w)] : things;
  const found = words.length
    ? all
        .map((f) => ({ f, n: rank(f, words) }))
        .filter((x) => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .map((x) => x.f)
    : all;
  const list = found
    .slice(0, SHOWN)
    .map((f) => row({ title: html`<a href="${f.href || './'}">${f.title}</a>`, note: f.where }));
  const more = found.length > SHOWN && html`<span class="soft">${trHtml`The first ${SHOWN} of ${found.length}`}</span>`;
  const none = empty(
    tr`Nothing found for "${asked}"`,
    tr`The search covers settings, bots, accounts, members, groups, systems and repositories.`,
    html`<a class="btn quiet" href="sessions?text=${encodeURIComponent(asked)}">${tr`Search in the content of tasks`}</a>`,
  );
  return {
    title: tr`Search`,
    asked,
    at: 'search',
    body: card(
      words.length ? tr`Results for "${asked}"` : tr`What you can do here`,
      list.length ? rows(list) : none,
      more,
    ),
  };
};
