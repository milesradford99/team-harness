// Groups: those the bots are in, whether they are enabled, and why not. The detail page enables and disables them and
// grants read access to sensitive repositories.

import { tr } from '../../../lang/index.ts';
import { botsOf, botTitle } from '../bots.ts';
import { type Part, type Screen, settingsOf, type View } from '../context.ts';
import { activity, historyOf, isGroup, resourcesOf, turnsOf } from '../data.ts';
import { enter, type GroupLine, groupsOf, type Lost, openButton, openedIn, type Presence } from '../groups-list.ts';
import { type Html, html, stamp, table, trHtml } from '../html.ts';
import { alert, button, careful, field, form, later, more, press, select } from '../ui.ts';
import { block, card, chip, empty, findIn, Names, pad } from './parts.ts';
import { edgeTable } from './people.ts';
import { turnTable } from './turns.ts';

type Known = { key: string; name: string; line?: GroupLine };

const sign = (b: Presence): Html =>
  b.direct ? chip('ok', tr`Available`) : b.open ? chip('ok', tr`Enabled`) : chip('warn', tr`Not enabled`);

const bare = (group: string) => group.replace(/^feishu:/, '');

/** With several bots each has its own state, and is enabled right where it is not. */
function state({ external, bots }: GroupLine, many: boolean): Html {
  if (external)
    return html`${chip('off', tr`Not supported`)}<div class="soft small">${tr`External group; the bot does not respond there`}</div>`;
  if (!many) return html`${bots.map(sign)}`;
  return html`${bots.map((b) => html`<div class="who"><span class="keep">${b.title}</span> ${sign(b)}</div>`)}`;
}

/** What Feishu says, plus those on record that the bot is no longer in. */
export const groupList: Part = async (w) => {
  const turns = turnsOf(w);
  const used = activity(turns, (t) => t.group);
  const lost: Lost[] = [];
  const live = await groupsOf(w, lost).catch((e: Error) => e);
  const bad = live instanceof Error || lost.length > 0;
  const now: Known[] = live instanceof Error ? [] : live.map((g) => ({ key: `feishu:${g.id}`, name: g.name, line: g }));
  const names = new Names(w, turns);
  const opened = historyOf(w)
    .current()
    .filter((e) => e.relation === 'reader')
    .map((e) => e.subject.slice('group:'.length));
  const old = [...new Set([...opened, ...used.keys()])]
    .filter((k) => isGroup(k) && !now.some((g) => g.key === k))
    .map((key): Known => ({ key, name: names.of(key) }));
  const many = botsOf(w).length > 1;
  const lines = [...now, ...old].map(({ key, line }) => {
    const a = used.get(key);
    const closed = line?.external ? [] : (line?.bots.filter((b) => !b.open) ?? []);
    // If several are not enabled, they are chosen on the detail page.
    const act =
      closed.length === 1
        ? openButton(bare(key), closed[0]?.id)
        : closed.length > 1 && html`<a class="btn mini" href="groups/${encodeURIComponent(key)}">${tr`Enable`}</a>`;
    return [
      names.link(key),
      line ? state(line, many) : bad ? html`<span class="soft">–</span>` : chip('off', tr`The bot was removed`),
      a?.count ?? 0,
      stamp(a?.last),
      line && html`${act} ${enter(w, line.id, tr`Open`)}`,
    ];
  });
  return html`${lost.length > 0 && pad(alert('bad', tr`Cannot read the list of groups: ${lost.map((x) => tr`${botTitle(w, x.id)}: ${x.why}`).join(tr`. `)}`))}${table([tr`Group`, tr`Status`, tr`#Tasks in 30 days`, tr`Last used`, ''], lines, empty(tr`The bot is in no groups yet`))}`;
};

export const groupsPage: View = (w): Screen => {
  const feishu = settingsOf(w)?.channel === 'feishu';
  const make = more(
    tr`Create a group`,
    form(
      'group-new',
      tr`Creating`,
      html`<div class="line">${field('name', tr`Group name`, { value: 'Team Harness' })}${button(tr`Create and enable`)}</div>`,
    ),
  );
  return {
    title: tr`Groups`,
    lead: tr`The groups the bots respond in. Once a group is enabled, its members can submit tasks and read business repositories.`,
    at: 'groups',
    body: feishu
      ? html`${findIn(tr`Search groups`)}${block(later('groups', tr`Reading the list of groups from Feishu`))}${block(pad(make, more(tr`Add an existing group`, html`<p>${trHtml`Open <b>Bots</b> in the group's settings in Feishu and add the bot; after a refresh the group is shown above. Both topic groups and ordinary groups work.`}</p>`)))}`
      : block(
          empty(
            tr`Feishu is not connected yet`,
            '',
            html`<a class="btn" href="guide/feishu">${tr`Connect Feishu`}</a>`,
          ),
        ),
  };
};

/** Whether one bot is enabled in this group. Disabling the first one disables the whole group. */
function useRow(group: string, b: Presence, many: boolean): Html {
  const who = { group: bare(group), ...(b.id ? { bot: b.id } : {}) };
  const close = b.id
    ? careful(
        tr`Disable`,
        tr`Once disabled, this bot no longer responds in this group. Other bots are not affected.`,
        press('group-close', tr`Disable`, { kind: 'no mini', with: who }),
      )
    : careful(
        tr`Disable`,
        tr`Once disabled, an admin has to approve the group again before it can be used. ${many ? tr`The other bots are disabled there too. ` : ''}The history is kept.`,
        press('group-close', tr`Disable`, { kind: 'no mini', with: who }),
      );
  const note = b.open
    ? tr`Members of the group can submit tasks and read all business repositories. Writing needs access or an approval.`
    : b.id
      ? tr`Once enabled, members of the group can submit tasks to it, and the content of the group is sent to its model provider.`
      : tr`Once enabled, members of the group can submit tasks and read all business repositories.`;
  return html`<div class="who"><div>${many && html`<b>${b.title}</b> `}${sign(b)}<div class="soft small">${note}</div></div><div class="r">${b.open ? close : openButton(bare(group), b.id)}</div></div>`;
}

export const groupPage: View = (w, { rest = '' }): Screen | undefined => {
  if (!isGroup(rest)) return undefined;
  const turns = turnsOf(w);
  const names = new Names(w, turns);
  const mine = turns.filter((t) => t.group === rest);
  const opened = openedIn(w);
  const all = botsOf(w);
  // In direct mode groups need not be enabled.
  const boxed = all
    .filter((b) => !b.settings.direct)
    .map((b): Presence => ({ id: b.id, title: botTitle(w, b.id), direct: false, open: opened(rest, b.id) }));
  const edges = historyOf(w)
    .current()
    .filter((e) => e.subject === `group:${rest}` && e.relation !== 'uses');
  const secret = resourcesOf(w).filter((r) => r.sensitive && !edges.some((e) => e.object === `res:${r.id}`));
  return {
    title: names.of(rest),
    at: 'groups',
    up: ['groups', tr`Groups`],
    ...(rest.startsWith('feishu:') ? { actions: enter(w, bare(rest)) } : {}),
    body: html`${boxed.length > 0 && card(tr`Use`, pad(...boxed.map((b) => useRow(rest, b, all.length > 1))))}
${card(
  tr`Repositories and tools it can read`,
  html`${edgeTable(names, edges, 'object')}${
    secret.length > 0 &&
    pad(
      form(
        'grant-read',
        tr`Granting`,
        html`<div class="line"><input type="hidden" name="group" value="${rest}">${select(
          'what',
          tr`Grant read access to a sensitive repository`,
          secret.map((r) => [r.id, r.id]),
        )}${button(tr`Grant access`, 'quiet')}</div>`,
      ),
    )
  }`,
)}
${card(tr`Recent tasks`, turnTable(w, mine.slice(0, 20), names, 'group'), mine.length > 20 && html`<a href="sessions?group=${encodeURIComponent(rest)}">${trHtml`View all ${mine.length}`}</a>`)}`,
  };
};
