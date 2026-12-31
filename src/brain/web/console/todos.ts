// The overview: what needs attention now and what can wait, with buttons for what can be done right there.
import { snapshotState } from '../../../executor/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { type PastTurn, shortClock, whyNot } from '../../../session/index.ts';
import { pickOf } from '../../account-pick.ts';
import { loginWarnings } from '../../key-expiry.ts';
import { expiryWarning } from '../../keys.ts';
import { readLineNow } from '../../line.ts';
import { ToolDrafts } from '../../tool-drafts.ts';
import { accountOf } from '../accounts.ts';
import { botsOf, botTitle, otherOf, stateOf } from '../bots.ts';
import { settingsOf, type Web } from '../context.ts';
import { DAY, FIRST, historyOf, keyOf } from '../data.ts';
import { openButton } from '../groups-list.ts';
import { extras, stepsOf } from '../guide.ts';
import { type Html, html, trHtml } from '../html.ts';
import { localRow } from '../local-step.ts';
import { computer } from '../repair.ts';
import { serviceOf } from '../running.ts';
import { press, row } from '../ui.ts';
import { draftPath } from './access-draft.ts';
import { accountKey } from './fix.ts';
import { changeKey, elsewhere } from './keys.ts';
import { type Names, toTurn } from './parts.ts';
import { clickedNote, heldOf, itemRow, pendingOf } from './pending.ts';
import { type LockedOut, lockedOut } from './troubles.ts';
import { trialName } from './version.ts';

const go = (href: string, text: string) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;

/** What the overview says: a one-sentence conclusion, what needs attention now, and what can wait. */
export interface Todos {
  /** Where the problem is if the bots do not work, empty if they do. */
  broken: string;
  now: Html[];
  later: Html[];
}

/** The service is not running well: not started, starting, or disconnected from Feishu. */
function service(w: Web): { broken: string; rows: Html[] } {
  if (settingsOf(w)?.channel !== 'feishu') return { broken: '', rows: [] };
  const now = serviceOf(w);
  if (now.state === 'starting') {
    const note = tr`It responds to messages once it is ready`;
    return {
      broken: tr`The service is starting`,
      rows: [row({ lamp: 'wait', title: tr`The service is starting`, note, action: go('status', tr`View the log`) })],
    };
  }
  if (now.state === 'off') {
    const note = tr`The bots cannot respond to any message`;
    const action = press('restart', tr`Start the service`, { kind: 'mini', busy: tr`Starting` });
    return {
      broken: tr`The service is not running, so the bots cannot respond`,
      rows: [row({ lamp: 'bad', title: tr`The service is not running`, note, action })],
    };
  }
  const lost = now.pulse.offline.filter((id) => otherOf(w, id));
  const rows = lost.map((id) => {
    const title = tr`The bot "${botTitle(w, id)}" is not connected to Feishu`;
    return row({ lamp: 'bad', title, note: tr`Other bots are not affected`, action: go(`bots/${id}`, tr`View`) });
  });
  if (!now.pulse.online) {
    const title = tr`Disconnected from Feishu`;
    rows.unshift(
      row({ lamp: 'bad', title, note: tr`Reconnecting automatically`, action: go('status', tr`View the log`) }),
    );
    return { broken: tr`Disconnected from Feishu`, rows };
  }
  const [one] = lost;
  return { broken: one ? tr`The bot "${botTitle(w, one)}" is not connected to Feishu` : '', rows };
}

/**
 * The network line has a problem and model requests are disabled: connected to Feishu, but every task fails. Bots
 * sharing a line are in one row.
 */
function line(w: Web): { broken: string; rows: Html[] } {
  const mine = botsOf(w).filter((b) => stateOf(w, b.id) === 'stopped');
  if (!mine.length) return { broken: '', rows: [] };
  const title = tr`Model requests are disabled for the bots ${mine.map((b) => tr`"${botTitle(w, b.id)}" `).join('')}`;
  const note = tr`Network line problem: ${readLineNow(w.state.db)?.problem ?? tr`the exit has not been confirmed yet`}. Tasks fail until it is solved`;
  return { broken: title, rows: [row({ lamp: 'bad', title, note, action: go('guide/line', tr`View the line`) })] };
}

/** Login expired or key no longer valid: sign in again or replace the key in this row. */
function relogin(w: Web, { bot, account, type, model }: LockedOut): Html {
  const title = tr`The bot "${botTitle(w, bot)}" cannot reach its model`;
  const page = `bots/${bot ?? FIRST}`;
  if (type === 'login' && account) {
    const action = press('account-login', tr`Sign in again`, {
      kind: 'mini',
      busy: tr`Getting the sign-in link`,
      with: { account },
    });
    return row({
      lamp: 'bad',
      title,
      note: tr`The login is no longer valid, so tasks fail until someone signs in again`,
      action,
    });
  }
  if (type === 'key' && account && model) {
    const note = tr`The API key is no longer valid, so tasks fail until it is replaced`;
    return row({ lamp: 'bad', title, note, action: accountKey(account, model) });
  }
  const note = tr`It uses the login of the agent on this machine. Sign in again on this machine, or use a separate account`;
  return row({ lamp: 'bad', title, note, action: go(page, tr`View`) });
}

/**
 * Problems of the runtime environment the program cannot fix; what can be repaired with one click is at the top of the
 * page.
 */
export function environment(w: Web): Html[] {
  const bad = computer(w).filter((c) => c.level === 'fail' && !c.repair);
  const { failed } = snapshotState(w.state.dataDir);
  const retry = press('environment-retry', tr`Retry now`, { kind: 'quiet mini' });
  return [
    ...bad.map((c) => row({ lamp: 'bad', title: c.text, note: c.fix, action: go('status', tr`View`) })),
    ...(failed
      ? [row({ lamp: 'warn', title: tr`Building the shared environment failed`, note: failed.why, action: retry })]
      : []),
  ];
}

/**
 * What waits for an admin to approve, authorize or resume can be clicked right there; for connections all changes have
 * to be read, so it opens its own page.
 */
const pending = (w: Web, turns: PastTurn[], names: Names): Html[] =>
  pendingOf(w, turns)
    .filter((x) => !x.idle)
    .map((x) =>
      x.kind === 'draft'
        ? row({
            lamp: 'warn',
            title: x.card.title,
            note: clickedNote(w, x) ?? tr`An agent wrote this configuration; it only takes effect once confirmed`,
            action: go(draftPath(x.card.id), tr`View the changes`),
          })
        : itemRow(w, names, x),
    );

/** This bot already works in this group: it waits for something else. */
function served(w: Web, group: string, bot: string | undefined): boolean {
  const mine = historyOf(w)
    .current()
    .filter((e) => e.subject === `group:${group}`);
  return mine.some((e) => (bot ? e.object === `bot:${bot}` : e.relation === 'reader'));
}

/**
 * Groups with tasks waiting are enabled here; if a computer's owner has to confirm, says who, as an admin cannot click
 * for them.
 */
function held(w: Web, turns: PastTurn[], names: Names): Html[] {
  const all = heldOf(w, turns);
  const isOpen = (id = 'open:') => id.startsWith('open:');
  const groups = Map.groupBy(
    all.filter(({ turn, wait }) => isOpen(wait?.id) && !served(w, turn.group, turn.bot)),
    ({ turn }) => `${turn.group} ${turn.bot ?? ''}`,
  );
  const opens = [...groups.values()].flatMap(([first, ...more]) => {
    if (!first) return [];
    const { group, bot } = first.turn;
    return row({
      lamp: 'warn',
      title: trHtml`The group ${names.link(group)} asks to be enabled${bot && tr` for the bot "${botTitle(w, bot)}"`}`,
      note: tr`${more.length + 1} ${plural(more.length + 1, 'task')} waiting to run`,
      action: openButton(group.replace(/^feishu:/, ''), bot),
    });
  });
  const owners = all.flatMap(({ turn, wait }) =>
    wait?.id.startsWith('use:computer:')
      ? row({
          lamp: 'wait',
          title: wait.title,
          note: trHtml`A task of ${names.link(keyOf(turn.commander))} is waiting; only the owner of the computer can confirm it in Feishu`,
          action: go(toTurn(turn), tr`View the task`),
        })
      : [],
  );
  return [...opens, ...owners];
}

/** Bots whose account's quota is used up while a backup account is available (D-105); switches right here. */
const spent = (w: Web): Html[] =>
  botsOf(w).flatMap((b) => {
    const asking = pickOf(w.state.db, b)?.asking;
    if (!asking) return [];
    const name = (id: string) => accountOf(w, id)?.name ?? id;
    const acts = asking.options.map((account, i) =>
      press('spare-use', tr`Switch to ${name(account)}`, {
        kind: i ? 'quiet mini' : 'mini',
        busy: tr`Switching`,
        with: { bot: b.id ?? '', account, here: '1' },
      }),
    );
    const note = tr`The account "${name(asking.account)}" resets at ${shortClock(asking.resetsAt)}. After switching, tasks continue right away; after the reset, new threads use it again automatically`;
    return row({
      lamp: 'warn',
      title: tr`The bot "${botTitle(w, b.id)}": the quota of its account is used up`,
      note: html`${note}<div class="acts">${acts}</div>`,
    });
  });

/** Credentials about to expire are replaced in this row; those that have to be verified again on their own page. */
const keys = (w: Web): Html[] =>
  w.state.secrets.list().flatMap((k) => {
    const title = expiryWarning(k);
    return title ? [row({ lamp: 'warn', title, action: elsewhere(w, k.name) ?? changeKey(w, k.name) })] : [];
  });

/** Tools whose sign-in is no longer valid or about to expire: sign in again in this row. */
const logins = ({ state: { db, secrets } }: Web): Html[] =>
  loginWarnings(db, secrets.logins).map(({ name, title, gone }) => {
    const action = press('tool-login', tr`Sign in again`, { kind: 'mini', busy: tr`Connecting`, with: { name } });
    return row({ lamp: gone ? 'bad' : 'warn', title, action });
  });

const drafts = (w: Web): Html[] =>
  new ToolDrafts(w.state.db, w.state.secrets).waiting().map((d) => {
    const note = tr`An agent wrote this configuration; it is only enabled once confirmed`;
    return row({
      lamp: 'warn',
      title: tr`The tool ${d.name} is waiting to be confirmed`,
      note,
      action: go(`tools/draft/${d.id}`, tr`View`),
    });
  });

function later(w: Web, turns: PastTurn[]): Html[] {
  const out: Html[] = [];
  const trial = w.versions?.current?.trial;
  if (trial)
    out.push(row({ lamp: 'warn', title: tr`Trying out ${trialName(trial)}`, action: go('version', tr`View`) }));
  const next = w.latest?.got;
  if (next?.newer)
    out.push(
      row({
        lamp: 'wait',
        title: tr`Version ${next.id} is available`,
        note: next.subject,
        action: go('version', tr`View`),
      }),
    );
  const failed = turns.filter((t) => t.status === 'failed' && Date.parse(t.createdAt) > Date.now() - DAY);
  if (failed.length) {
    // What the reasons are and how many of each, the most frequent first.
    const why = [...Map.groupBy(whyNot(w.state.db, failed).values(), (x) => x)]
      .sort(([, a], [, b]) => b.length - a.length)
      .map(([said, l]) => (l.length > 1 ? tr`${said} (${l.length} times)` : said));
    out.push(
      row({
        lamp: 'warn',
        title: tr`${failed.length} ${plural(failed.length, 'task')} failed in the last 24 hours`,
        note: why.join(tr`. `),
        action: go('sessions?status=failed&days=1', tr`View`),
      }),
    );
  }
  return out;
}

/**
 * What is not configured: if nothing works without it, it needs attention now; Feishu if skipped, and the code platform
 * and Harness repository the installation does not ask about, can wait.
 */
function steps(w: Web): { now: Html[]; later: Html[] } {
  const setUp = (id: string) => go(`guide/${id}`, tr`Set it up`);
  const left = stepsOf(w).filter((x) => x.state !== 'done' && x.id !== 'start' && x.id !== 'machine');
  const now = left.filter((s) => s.state === 'todo');
  const skipped = left.filter((s) => s.state === 'skip');
  return {
    now: now.map((s) => row({ lamp: 'bad', title: tr`Not set up completely: ${s.name}`, action: setUp(s.id) })),
    later: [
      ...skipped.map((s) => row({ lamp: 'wait', title: tr`Not set up yet: ${s.name}`, action: setUp(s.id) })),
      ...extras(w).map((x) =>
        row({ lamp: 'wait', title: tr`Not set up yet: ${x.name}`, note: x.without, action: setUp(x.id) }),
      ),
    ],
  };
}

export function todosOf(w: Web, turns: PastTurn[], names: Names): Todos {
  const locked = lockedOut(w, turns);
  const running = service(w);
  const stopped = line(w);
  const setup = steps(w);
  return {
    broken:
      running.broken ||
      stopped.broken ||
      (locked[0] ? tr`The bot "${botTitle(w, locked[0].bot)}" cannot reach its model` : ''),
    now: [
      ...running.rows,
      ...stopped.rows,
      ...locked.map((x) => relogin(w, x)),
      ...environment(w),
      ...setup.now,
      ...pending(w, turns, names),
      ...spent(w),
      ...held(w, turns, names),
      ...drafts(w),
      ...keys(w),
      ...logins(w),
    ],
    later: [...later(w, turns), ...localRow(w), ...setup.later],
  };
}
