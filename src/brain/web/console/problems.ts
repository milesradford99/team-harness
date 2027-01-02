// What goes wrong while the service runs, and handing it to a bot (D-136). One part for two pages: the overview has
// the last day, the "Service status" page everything of the last week, the settings and the bug reports.
import { plural, tr } from '../../../lang/index.ts';
import { pastTasks } from '../../../session/index.ts';
import { issueLink, ProblemReports } from '../../problem-reports.ts';
import { DAILY_AT, LOOKED_MS, WatchedProblems, type Watching } from '../../problem-watch.ts';
import { type Problem, problemsSince, type Source } from '../../problems.ts';
import { botsOf, botTitle } from '../bots.ts';
import { type Act, grantsOf, type Web } from '../context.ts';
import { DAY, FIRST, hasTurns, historyOf, turnsOf } from '../data.ts';
import { type Html, html, type Part, stamp, trHtml, when } from '../html.ts';
import { serviceOf } from '../running.ts';
import { button, form, menu, more, out, press, row, rows, select } from '../ui.ts';
import { card, chip, pad, toTurn } from './parts.ts';

const SHOWN = { brief: 3, full: 20 };
const SOURCES: Record<Source, string> = {
  log: tr`Service log`,
  task: tr`Failed task`,
  tool: tr`Server-side tool`,
  call: tr`Tool call inside a task`,
};

const go = (href: string, text: string) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;

/** Before the service has ever run there is nothing to look at. */
const found = (w: Web): Problem[] => (hasTurns(w) ? problemsSince(w.state, Date.now() - LOOKED_MS) : []);

function problemRow(w: Web, p: Problem, handed: boolean): Html {
  const [turn] = p.turns.length ? turnsOf(w, { ids: p.turns, limit: 1 }) : [];
  return row({
    lamp: p.minor ? 'wait' : p.level,
    title: html`<span class="clip">${p.text}</span>`,
    note: html`${SOURCES[p.source]}${tr`; `}${p.times > 1 && html`${tr`${p.times} times`}${tr`; `}`}${trHtml`last ${stamp(p.last)}`}${handed && html`${tr`; `}${tr`handed to the bot`}`}`,
    ...(turn ? { action: go(toTurn(turn), tr`View the task`) } : {}),
  });
}

/** Chooses who it runs for and which bot does it. Nothing starts before that admin agrees in Feishu. */
function chooser(w: Web, admins: string[], label: string): Html {
  const { nameOf } = historyOf(w);
  const bots = botsOf(w).map((b): [string, string] => [b.id ?? FIRST, botTitle(w, b.id)]);
  const body = form(
    'problems-ask',
    tr`Sending`,
    html`<div class="fill">${select(
      'who',
      tr`Admin`,
      admins.map((a) => [a, nameOf(a)]),
    )}${select('bot', tr`Bot`, bots)}</div>`,
    html`<p class="tip">${tr`The bot works in this admin's private chat, with their access. They first have to agree on a card in Feishu. Every analysis uses the quota of the bot's model.`}</p>`,
    html`<div class="end">${button(tr`Send`, 'mini')}</div>`,
  );
  return menu('problems-ask', label, label, body, 'btn mini');
}

function lastLine(w: Web, { last }: Watching): Part {
  if (!last) return '';
  if (!last.kinds) return trHtml`Last checked ${when(last.at)}, nothing new`;
  const task = pastTasks(w.state.db).find((t) => t.id === last.task);
  const said = tr`Last analyzed ${when(last.at)}, ${last.kinds} ${plural(last.kinds, 'kind of problem', 'kinds of problems')}`;
  return task ? html`${said}${tr`; `}<a href="sessions/${task.sessionKey}">${tr`view the result`}</a>` : said;
}

/** Whether a bot analyzes them, and what can be done about it. The overview has no settings. */
function analysis(w: Web, brief: boolean): Html | undefined {
  const admins = grantsOf(w)
    .admins()
    .filter((a) => a.startsWith('feishu:'));
  if (!admins.length) return undefined;
  const watched = new WatchedProblems(w.state.db);
  const now = watched.get();
  const name = now && historyOf(w).nameOf(now.who);
  if (!now || now.state === 'off')
    return row({
      ...(now?.trouble ? { lamp: 'warn' as const } : {}),
      title: html`<b>${tr`Have a bot analyze and fix them`}</b>`,
      note:
        now?.trouble ??
        tr`It fixes what it can, lists what needs a person, and prepares reports for bugs of Team Harness`,
      action: brief ? go('status#problems', tr`Set it up`) : chooser(w, admins, tr`Choose`),
    });
  const off = (label: string) => press('problems-off', label, { kind: 'quiet mini' });
  if (now.state !== 'on')
    return row({
      lamp: 'wait',
      title: tr`Waiting for ${name} to agree in Feishu`,
      note:
        now.state === 'new'
          ? tr`The card is sent as soon as the service is running`
          : tr`The bot sent them a private card`,
      ...(brief ? {} : { action: off(tr`Cancel`) }),
    });
  const busy = watched.busy() || now.run;
  return row({
    lamp: now.trouble ? 'warn' : 'ok',
    title: tr`The bot "${botTitle(w, now.bot)}" analyzes new problems every day at ${DAILY_AT}:00`,
    note: now.trouble ?? html`${trHtml`With the access of ${name}`}${now.last && tr`; `}${lastLine(w, now)}`,
    action: html`<div class="acts">${busy ? chip('warn', tr`Analyzing`) : press('problems-run', tr`Analyze now`, { kind: 'quiet mini' })}${!brief && off(tr`Turn off`)}</div>`,
  });
}

function reports(w: Web): Html | undefined {
  const all = new ProblemReports(w.state).list();
  if (!all.length) return undefined;
  const list = all.map((r) =>
    row({
      title: r.title,
      note: html`${stamp(r.at)}${more(tr`View the report`, html`<pre tabindex="0">${r.body}</pre>`)}`,
      action: html`<div class="acts">${out(issueLink(r), tr`Submit an issue`, 'btn quiet mini')}<button type="button" class="btn quiet mini" data-copy="${`${r.title}\n\n${r.body}`}">${tr`Copy`}</button>${press('problems-report-delete', tr`Delete`, { kind: 'quiet mini', with: { id: String(r.id) } })}</div>`,
    }),
  );
  return html`${pad(html`<p><b>${tr`Bug reports for Team Harness`}</b></p><p class="soft small">${tr`Written by the bot; nothing has been sent. Names, addresses and credentials were removed, but please check the text before you submit it. Without a GitHub account, copy it and pass it on to the developers.`}</p>`)}${rows(list)}`;
}

/** brief: for the overview, which has nothing to say if all was well for a day. */
export function problemCard(w: Web, brief = false): Html | undefined {
  const all = found(w);
  const handed = new WatchedProblems(w.state.db).get()?.handed ?? {};
  const real = all.filter((p) => !p.minor && (!brief || p.last > Date.now() - DAY));
  if (brief && !real.length) return undefined;
  const list = real.slice(0, brief ? SHOWN.brief : SHOWN.full);
  const minor = brief ? [] : all.filter((p) => p.minor);
  const line = (p: Problem) => problemRow(w, p, handed[p.id] !== undefined);
  const agent = analysis(w, brief);
  const rest = real.length - list.length;
  const body = html`${(agent || list.length > 0) && rows([...(agent ? [agent] : []), ...list.map(line)])}${
    !real.length && pad(html`<p class="soft">${tr`No problems in the last 7 days.`}</p>`)
  }${
    (rest > 0 || minor.length > 0) &&
    !brief &&
    pad(
      rest > 0 &&
        html`<p class="soft small">${trHtml`${rest} earlier ${plural(rest, 'kind of problem is', 'kinds of problems are')} not listed.`}</p>`,
      minor.length > 0 &&
        more(
          tr`Recovers by itself or part of normal work: ${minor.length}`,
          rows(minor.slice(0, SHOWN.full).map(line)),
        ),
    )
  }${!brief && reports(w)}`;
  const side = brief
    ? html`<a href="status#problems">${rest > 0 ? tr`View all ${real.length}` : tr`View`}</a>`
    : html`<span class="soft">${tr`Last 7 days`}</span>`;
  return html`<div id="problems">${card(brief ? tr`Problems in the last 24 hours` : tr`Runtime problems`, body, side)}</div>`;
}

export const problemActs: Record<string, Act> = {
  'problems-ask': (w, f) => {
    const who = f.get('who');
    const bot = botsOf(w).find((b) => (b.id ?? FIRST) === f.get('bot'));
    if (!bot || !who.startsWith('feishu:') || !grantsOf(w).admins().includes(who))
      return { bad: tr`This admin or bot no longer exists. Choose again.` };
    const named = botsOf(w).length > 1 ? { botName: botTitle(w, bot.id) } : {};
    new WatchedProblems(w.state.db).ask({ who, ...(bot.id ? { bot: bot.id } : {}), ...named });
    const name = historyOf(w).nameOf(who);
    return serviceOf(w).state === 'on'
      ? { good: tr`A card was sent to ${name}. The analysis starts once they agree.` }
      : { good: tr`${name} gets a card once the service is running.` };
  },
  'problems-run': (w) => {
    new WatchedProblems(w.state.db).set({ run: true });
    return serviceOf(w).state === 'on'
      ? { good: tr`The analysis is starting. The result arrives in the private chat.` }
      : { good: tr`The analysis starts once the service is running.` };
  },
  'problems-off': (w) => {
    new WatchedProblems(w.state.db).set({ state: 'off', run: false, trouble: undefined });
    return { good: tr`Turned off. A running analysis is not interrupted.` };
  },
  'problems-report-delete': (w, f) => {
    new ProblemReports(w.state).remove(Number(f.get('id')));
    return { good: tr`Deleted.` };
  },
};
