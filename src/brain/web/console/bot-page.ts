// The settings of a bot (D-88, D-116), the same page for the first and the others: the common ones each have a row that
// can be changed with a click, the rare ones are under "Advanced settings".
// The first one sends approvals and notices and cannot be deleted.
import { feishuScopesPage } from '../../../channels/index.ts';
import { AGENT_NAMES, type Bot, LOGIN_NAMES, loginType } from '../../../config/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { accountUsers } from '../accounts.ts';
import { anyIn, anyOf, hrefOf, runOf, tryRun } from '../bot-edit.ts';
import { botIn, botsOf, botTitle, dropBot, GONE } from '../bots.ts';
import { type Act, type Part, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { activity, FIRST, turnsOf } from '../data.ts';
import { movedNote, officeOf, progress, reportOf } from '../feishu-link.ts';
import { reportRows } from '../feishu-step.ts';
import { enter, groupsOf, type Lost, type Presence } from '../groups-list.ts';
import { type Part as Content, type Html, html, stamp, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { lineRow } from '../line-switch.ts';
import { MODES } from '../mode-step.ts';
import { alert, button, careful, field, form, later, more, out, poll, press, row, rows } from '../ui.ts';
import { accountTools, accountToolsActs, accountToolsRow } from './account-tools.ts';
import { addPage } from './bot-add.ts';
import { accountMenu, accountNow, agentMenu, agentOf, modelMenu, modelName, modelNote, nameMenu } from './bot-menu.ts';
import { doing, runAt, which } from './bot-run.ts';
import { signOf } from './bots.ts';
import { card, empty, pad } from './parts.ts';
import { spareActs, sparesCard } from './spares.ts';

/** How things are on the Feishu side: permissions, events and callbacks, and how to add what is missing. */
export const botFeishu: Part = async (w, { q }) => {
  const b = anyOf(w, q.get('bot') || undefined);
  if (!b) return { go: 'bots' };
  const fix = (label: string) =>
    press('bot-ask', label, { kind: 'mini', busy: tr`Getting the confirmation link`, with: { bot: b.id ?? '' } });
  const r = await (b.id ? officeOf(w, b.id)?.report() : reportOf(w));
  if (!r) return alert('bad', tr`The App Secret is missing.`, fix(tr`Authorize again`));
  if (r.problem) return alert('bad', tr`Cannot connect to Feishu: ${r.problem}`, fix(tr`Authorize again`));
  const { missing, good } = reportRows(r);
  const lost = r.needs.filter((n) => !n.granted).map((n) => n.scope);
  const page = feishuScopesPage(b.settings.feishu ?? { appId: b.id ?? '' }, lost);
  return html`${missing.length > 0 && html`${rows(missing)}<div class="end">${out(page, tr`Add them on the open platform`, 'btn quiet mini')} ${fix(tr`Add with one click`)}</div>`}
${missing.length ? '' : rows([row({ lamp: 'ok', title: tr`Connected; bot name: ${r.bot || botTitle(w, b.id)}`, note: tr`Permissions, events and callbacks are all set up` })])}
${more(tr`${good.length} already in place`, rows(good))}`;
};

/**
 * The switch for a group; if the bot is not in the group, turning it on also joins. Disabling the first one disables
 * the whole group, so that has to be clear.
 */
function groupSwitch(
  group: string,
  name: string,
  { id, open }: Pick<Presence, 'id' | 'open'>,
  many: boolean,
  joined = true,
): Html {
  const go = { group, ...(id ? { bot: id } : {}) };
  if (open && !id) {
    const others = many ? tr`The other bots are disabled there too. ` : '';
    return careful(
      tr`Disable`,
      tr`Once disabled, an admin has to approve the group again before it can be used. ${others}The history is kept.`,
      press('group-close', tr`Disable`, { kind: 'no mini', with: go }),
    );
  }
  const label = tr`${open ? tr`Disable` : tr`Enable`} "${name}"`;
  return html`<form class="in-line" method="post" action="do/${open ? 'group-close' : joined ? 'group-open' : 'group-join'}" data-live>${Object.entries(go).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="switch" role="switch" aria-checked="${open ? 'true' : 'false'}" title="${label}"><span class="vh">${label}</span></button></form>`;
}

/** Which groups it is in and whether they are enabled. */
export const botGroups: Part = async (w, { q }) => {
  const b = anyOf(w, q.get('bot') || undefined);
  if (!b) return { go: 'bots' };
  const lost: Lost[] = [];
  const all = await groupsOf(w, lost);
  const unread = lost.find((x) => x.id === b.id);
  if (unread) return pad(alert('bad', tr`Cannot read the list of groups: ${unread.why}`));
  const mine = all.flatMap((g) => g.bots.filter((x) => x.id === b.id).map((x) => ({ g, x })));
  const rest = all.filter((g) => !g.external && !g.bots.some((x) => x.id === b.id));
  if (!mine.length && !rest.length)
    return empty(
      tr`The bot is in no groups yet`,
      tr`Open the bots in the group's settings in Feishu and add it, then refresh this page.`,
    );
  const many = botsOf(w).length > 1;
  const note = tr`The bot is not in the group; `;
  const others = rest.map((g) => {
    if (!b.settings.direct)
      return row({
        lamp: 'wait',
        title: g.name,
        note: tr`${note}enabling joins automatically`,
        action: html`<div class="acts">${groupSwitch(g.id, g.name, { id: b.id, open: false }, many, false)}</div>`,
      });
    const join = press('group-join', tr`Join`, {
      ...{ kind: 'quiet mini', busy: tr`Joining` },
      with: { group: g.id, bot: b.id ?? '' },
    });
    return row({
      lamp: 'wait',
      title: g.name,
      note: tr`${note}authorized members can use it here after joining`,
      action: join,
    });
  });
  return rows([
    ...mine.map(({ g, x }) => {
      if (g.external)
        return row({ lamp: 'wait', title: g.name, note: tr`External group; the bot does not respond there` });
      const open = enter(w, g.id, tr`Open`, 'text mini');
      if (x.direct)
        return row({ lamp: 'ok', title: g.name, note: tr`Authorized members can use it here`, action: open });
      const action = html`<div class="acts">${open}${groupSwitch(g.id, g.name, x, many)}</div>`;
      return row({ lamp: x.open ? 'ok' : 'warn', title: g.name, note: x.open ? tr`Enabled` : tr`Not enabled`, action });
    }),
    ...others,
  ]);
};

function feishuCard(w: Web, b: Bot): Html {
  const app = b.settings.feishu?.appId;
  const link = (text: string) => html`<a class="btn quiet mini" href="guide/feishu">${text}</a>`;
  if (!app || settingsOf(w)?.channel !== 'feishu')
    return card(
      tr`Feishu app`,
      rows([
        row({
          lamp: 'wait',
          title: app ? tr`Not enabled` : tr`Feishu is not connected yet`,
          action: link(tr`Connect Feishu`),
        }),
      ]),
    );
  const asking = w.bot?.appId === app && !w.bot.done && w.bot;
  const now = asking
    ? poll('bot-link', progress(asking, 'bot-retry'))
    : later(`bot-feishu?bot=${b.id ?? ''}`, tr`Checking the Feishu app`);
  const change = !b.id && html` <a href="guide/feishu?with=new">${tr`Use another app`}</a>`;
  return card(
    tr`Feishu app`,
    html`${!b.id && movedNote(w)}${pad(now)}`,
    html`<code class="soft small">${app}</code>${change}`,
  );
}

/** A common setting: what it is called, what it is now and how to change it. */
const line = (name: string, now: Content, note: Content, action: Html) =>
  html`<li><span class="k">${name}</span><div class="grow">${now}${note && html`<div class="soft small">${note}</div>`}</div><div class="r">${action}</div></li>`;

function common(w: Web, b: Bot): Html {
  const quiet = 'btn quiet mini';
  const { id, name, note } = accountNow(w, b);
  const shared = id ? accountUsers(w, id).filter((u) => !u.later && u.id !== b.id).length : 0;
  const about = shared ? tr`${note}; also used by ${shared} other ${plural(shared, 'bot')}` : note;
  return card(
    tr`Common settings`,
    html`<ul class="rows">${line(tr`Name`, botTitle(w, b.id), '', nameMenu(w, b, tr`Rename`, quiet))}
${line(tr`Agent`, AGENT_NAMES[agentOf(b)], '', agentMenu(b, quiet, tr`Change`))}
${line(tr`Account`, id ? html`<a href="accounts/${id}">${name}</a>` : name, about, accountMenu(w, b, quiet, tr`Change`))}
${line(tr`Model`, modelName(b), modelNote(b), modelMenu(b, quiet, tr`Change`))}</ul>`,
  );
}

/** If all threads share one directory, it can be changed here, or back to one for each. */
const dirCard = (b: Bot, dir: string) =>
  card(
    tr`Working directory`,
    pad(
      form(
        'bot-dir',
        tr`Verifying`,
        which(b.id),
        field('dir', tr`Working directory`, {
          value: dir,
          hint: tr`All threads share this directory now. If you clear it, each thread uses a directory of its own with the connected repositories ready in it.`,
        }),
        html`<div class="end">${button(tr`Verify and save`, 'quiet')}</div>`,
      ),
    ),
  );

function advanced(w: Web, b: Bot): Html {
  const { direct, line: route } = b.settings;
  const to = direct ? 'sandbox' : 'direct';
  const spares = direct?.spares?.length ?? 0;
  const tools = accountTools(b);
  const now = [
    tr`Mode: ${MODES[direct ? 'direct' : 'sandbox']}`,
    ...(direct ? [tr`Backup accounts: ${spares ? tr`${spares}` : tr`none`}`] : []),
    ...(tools ? [tr`Tools of the account: ${tools}`] : []),
    tr`Network line: ${route ? tr`On` : tr`Off`}`,
  ].join(' · ');
  const mode = row({
    title: MODES[direct ? 'direct' : 'sandbox'],
    note: direct
      ? tr`Runs directly on this machine without a sandbox and approvals`
      : tr`Runs in the sandbox; writing needs access or an approval`,
    action: html`<a class="btn quiet mini" href="${runAt(b.id, to)}">${trHtml`Change to ${MODES[to]}`}</a>`,
  });
  return html`<details class="fold" id="advanced"><summary>${icon('right')}<b>${tr`Advanced settings`}</b><span class="small">${now}</span></summary><div>
${card(tr`Mode`, rows([mode]))}
${direct?.dir && dirCard(b, direct.dir)}
${sparesCard(w, b)}
${tools && card(tr`Tools of the account`, rows([accountToolsRow(b)]))}
${card(tr`Network`, rows([lineRow(w, b.id)]))}
${direct?.account && card(LOGIN_NAMES[loginType(direct.account)], later(`account-login?account=${direct.account}`, tr`Reading the login`))}</div></details>`;
}

const GROUPS = tr`Once enabled, the content of the group is sent to the model provider of this bot`;

export const botPage: View = (w, v): Screen | undefined => {
  if (v.rest === 'add') return addPage(w, v);
  const b = anyOf(w, v.rest === FIRST ? undefined : v.rest);
  if (!b) return undefined;
  const here = hrefOf(b.id);
  if (w.bot?.done === here) w.bot = undefined;
  const title = botTitle(w, b.id);
  const one = doing(w, b, v);
  if (one) return { ...one, at: 'bots', up: [here, title] };
  const used = activity(turnsOf(w), (t) => t.bot ?? '').get(b.id ?? '');
  const drop =
    b.id &&
    careful(
      tr`Delete the bot`,
      tr`Once deleted, this bot no longer responds and its unfinished tasks do not continue. Task records and usage are kept; the Feishu app has to be disabled separately on the open platform.`,
      press('bot-drop', tr`Delete`, { kind: 'no mini', with: { bot: b.id } }),
    );
  return {
    title,
    at: 'bots',
    up: ['bots', tr`Bots`],
    lead: trHtml`<a href="sessions?bot=${b.id ?? FIRST}">${used?.count ?? 0} ${plural(used?.count ?? 0, 'task')} in the last 30 days</a>, last used ${stamp(used?.last)}`,
    actions: signOf(w, b.id),
    body: html`${common(w, b)}
${card(tr`Groups`, later(`bot-groups?bot=${b.id ?? ''}`, tr`Reading the list of groups from Feishu`), !b.settings.direct && html`<span class="soft">${GROUPS}</span>`)}
${feishuCard(w, b)}
${advanced(w, b)}
<div class="foot">${drop || tr`This bot sends the approvals and notices, so it cannot be deleted.`}</div>`,
  };
};

export const pageActs: Record<string, Act> = {
  ...spareActs,
  ...accountToolsActs,
  'bot-dir': async (w, f) => {
    const b = anyIn(w, f);
    const run = b && runOf(w, b.id);
    if (!run?.direct) return GONE;
    const { dir: _, ...own } = run.direct;
    const dir = f.get('dir');
    const r = await tryRun(w, b?.id, { ...run, direct: { ...own, ...(dir ? { dir } : {}) } });
    return 'bad' in r
      ? { bad: tr`The working directory was not changed. ${r.bad}` }
      : { good: tr`The working directory was changed and verified.` };
  },
  'bot-drop': (w, f) => {
    const b = botIn(w, f);
    if (!b) return GONE;
    if (w.bot?.appId === b.id) w.bot = undefined;
    dropBot(w, b);
    return { go: 'bots', good: tr`The bot "${b.name}" was deleted.` };
  },
};
