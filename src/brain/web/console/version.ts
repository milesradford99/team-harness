// Versions: which one is in use, what a new one changes, updating and rolling back (D-76). How it switches is in
// ../../update.ts, trying out branches in trial.ts.
import { setTimeout as delay } from 'node:timers/promises';
import { type Latest, type Trial, type Version, Versions } from '../../../config/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { backupsIn, type Changed, rollback, type Updating, update } from '../../update.ts';
import type { Act, Part, Screen, View, Web } from '../context.ts';
import { turnsOf } from '../data.ts';
import { type Part as Content, type Html, html, stamp, table, trHtml, when } from '../html.ts';
import { outdated } from '../running.ts';
import { alert, careful, later, poll, press, row, rows, waiting } from '../ui.ts';
import { block, card, chip, empty, facts, pad } from './parts.ts';

/** Does not check again if it did within this time. */
const FRESH_MS = 60_000;

/**
 * Checks for the latest version and keeps it in w.latest; the overview uses the last result and does not wait for it.
 */
export function checkLatest(w: Web): Promise<Latest | Error> | undefined {
  const { source, versions, latest } = w;
  if (!source || !versions) return undefined;
  if (latest && Date.now() - latest.at < FRESH_MS) return latest.value;
  const value = source.latest(versions.current?.commit).catch((e: Error) => e);
  const mine: NonNullable<Web['latest']> = { at: Date.now(), value, ...(latest?.got ? { got: latest.got } : {}) };
  w.latest = mine;
  void value.then((v) => {
    if (!(v instanceof Error)) mine.got = v;
  });
  return value;
}

export const code = (commit: string | undefined) => (commit ? html`<code>${commit.slice(0, 7)}</code>` : '–');

export const trialName = ({ pr, branch }: Omit<Trial, 'from'>) =>
  pr ? tr`PR #${pr} (${branch})` : tr`the branch ${branch}`;

/** What a restart affects. */
export function effect(w: Web): string {
  const n = turnsOf(w).filter((t) => t.status === 'running').length;
  return n
    ? tr`${n} ${plural(n, 'task is', 'tasks are')} running and ${plural(n, 'continues', 'continue')} automatically after the restart.`
    : tr`No tasks are running now.`;
}

export const latestPart: Part = async (w) => {
  const got = await checkLatest(w);
  if (!got) return html``;
  if (got instanceof Error) {
    return rows([
      row({
        lamp: 'bad',
        title: tr`Cannot check for a new version`,
        note: got.message,
        action: press('version-check', tr`Retry`, { kind: 'quiet mini', busy: tr`Checking` }),
      }),
    ]);
  }
  if (!got.newer) {
    const title = w.versions?.current?.trial
      ? tr`The default branch has no newer changes`
      : tr`This is the latest version`;
    return rows([row({ lamp: 'ok', title })]);
  }
  const more = (got.total ?? 0) - got.changes.length;
  const aside =
    got.aside && tr`The current version is not on the default branch; after the update its own changes are gone. `;
  const lines: Content[][] = got.changes.map((c) => [code(c.commit), c.subject, stamp(c.at)]);
  if (more > 0)
    lines.push(['', html`<span class="soft">${trHtml`and ${more} earlier ${plural(more, 'change')}`}</span>`, '']);
  const summary = row({
    lamp: 'wait',
    title: html`<b>${got.id}</b>`,
    note: trHtml`${aside}The service keeps running during the installation and restarts by itself afterwards. ${effect(w)}`,
    action: press('update', tr`Update`, { with: { id: got.id }, busy: tr`Starting now` }),
  });
  const heads = [
    tr`Commit`,
    got.total === undefined ? tr`Latest change` : tr`Changes included (${got.total})`,
    tr`#Time`,
  ];
  return html`${rows([summary])}${table(heads, lines, '')}`;
};

/** While updating, the page only shows the progress. */
export const changing: Part = (w) => {
  const job = w.change;
  if (!job || job.failed || job.done) return { go: 'version' };
  const [now = tr`Starting now`, ...before] = job.steps.toReversed();
  return rows([...before.reverse().map((s) => row({ lamp: 'ok', title: s })), row({ title: waiting(now) })]);
};

function installed(w: Web, versions: Versions): Html {
  const now = versions.current?.id;
  const line = (v: Version) => [
    html`<b class="keep">${v.id}</b>${v.trial && html`<div class="soft small clip">${trHtml`Trial of ${trialName(v.trial)}`}</div>`}`,
    html`<div class="clip">${v.subject ?? tr`Local source`}</div>`,
    stamp(v.at),
    stamp(v.installedAt),
    v.id === now
      ? chip('ok', tr`Current version`)
      : careful(
          tr`Roll back`,
          tr`Switches to this version and restarts the service. Task records, access and configuration are kept. ${effect(w)}`,
          press('rollback', tr`Roll back to this version`, {
            kind: 'mini',
            with: { id: v.id },
            busy: tr`Starting now`,
          }),
        ),
  ];
  return card(
    tr`Installed versions`,
    table([tr`Version`, tr`Last change`, tr`Committed`, tr`Installed`, ''], versions.list().map(line), ''),
  );
}

/** Keeps reminding while trying something out, so switching back is not forgotten. */
function trying(w: Web, versions: Versions): Html | false {
  const [now, home] = [versions.current, versions.home];
  if (!now?.trial || !home || home.id === now.id) return false;
  const end = press('rollback', tr`End the trial`, { kind: 'mini', with: { id: home.id }, busy: tr`Starting now` });
  return alert(
    'warn',
    tr`You are trying out ${trialName(now.trial)}. Ending it goes back to version ${home.id} and restarts the service. ${effect(w)}`,
    end,
  );
}

function mismatch(w: Web, now: Version | undefined): Html | false {
  if (Versions.running && now && now.id !== Versions.running)
    return alert(
      'warn',
      tr`The version was changed in another window. Run team-harness again in the terminal to use the admin console of the new version.`,
    );
  return outdated(w);
}

export const versionPage: View = (w): Screen => {
  const { versions, source, change } = w;
  const base = {
    title: tr`Updates`,
    at: 'version',
    lead: tr`See what a new version changes, update, roll back or try out a branch.`,
  };
  if (!versions) {
    const note = tr`It runs directly from source or from the npm package. Install it with ./install.sh in the source directory to update and roll back here.`;
    return { ...base, body: block(empty(tr`This installation does not support updating here`, note)) };
  }
  if (change && !change.failed && !change.done) {
    const body = html`${card(change.title, poll('changing', rows([row({ title: waiting(tr`Starting now`) })]), 1000, 60))}
<p class="foot">${tr`You can close this page without affecting the update. Do not close the terminal that runs team-harness.`}</p>`;
    return { ...base, body };
  }
  const now = versions.current;
  const about: [string, Html | string][] = [
    [tr`Version`, html`<b>${now?.id ?? '–'}</b>`],
    [tr`Last change`, now?.subject ?? tr`Local source`],
    [tr`Installed`, when(now?.installedAt)],
    [tr`Updates from`, source ? html`<code>${source.name}</code>` : tr`not recorded`],
  ];
  return {
    ...base,
    body: html`${change?.failed && alert('bad', change.failed)}${mismatch(w, now)}${trying(w, versions)}
${card(tr`Current version`, pad(facts(about)))}
${card(tr`Latest version`, source ? later('latest', tr`Checking for a new version`) : empty(tr`Cannot check for a new version`, tr`The source directory used for the installation has no remote repository. Clone the source from the git repository and run ./install.sh again.`))}
${installed(w, versions)}
${source && card(tr`Try out a branch or PR`, later('branches', tr`Reading the branches`))}
<p class="foot">${trHtml`The current version and the last 2 installed ones are kept, and during a trial also the one before it. A rollback only changes the program and does not affect data. The backups of the database and configuration made before updates and trials are in <code>${backupsIn(w.state.dataDir)}</code>; the last 3 are kept.`}</p>`,
  };
};

/**
 * Lets the browser open the progress page first: a rollback may be done in an instant, and with the old admin console
 * gone the browser would think it was disconnected.
 */
const HEAD_START_MS = 1500;

/**
 * Done in the background while the page shows the progress. When it works, the admin console of the new version takes
 * over.
 */
export function run(w: Web, title: string, what: (o: Omit<Updating, 'source'>) => Promise<Changed>) {
  const { versions, state, runner } = w;
  if (!versions) return { bad: tr`This installation does not support updating here.` };
  if (w.change && !w.change.failed && !w.change.done) return { go: 'version' };
  const stop = new AbortController();
  const job: NonNullable<Web['change']> = { title, steps: [], stop };
  w.change = job;
  const say = (s: string) => job.steps.push(s);
  const start = () => what({ state, runner, versions, say, signal: stop.signal });
  void delay(HEAD_START_MS, undefined, { signal: stop.signal })
    .then(start)
    .then(
      ({ to, notes }) => {
        job.done = to;
        w.latest = undefined;
        w.moved?.([tr`Switched to version ${to.id}.`, ...notes].join(' '));
      },
      (e: Error) => {
        job.failed = e.message;
      },
    );
  return { go: 'version' };
}

export const versionActs: Record<string, Act> = {
  'version-check': (w) => {
    w.latest = undefined;
    w.branches = undefined;
    return { go: 'version' };
  },
  update: async (w, f) => {
    const { source } = w;
    const got = await checkLatest(w);
    if (!source || !got) return { bad: tr`This installation does not support updating here.` };
    if (got instanceof Error) return { bad: got.message };
    // Only installs the one that was seen on the page.
    if (got.id !== f.get('id')) return { bad: tr`There is an even newer version. Look at its changes and try again.` };
    return run(w, tr`Updating to ${got.id}`, (o) => update({ ...o, source }, got));
  },
  rollback: (w, f) => {
    const id = f.get('id');
    return run(w, tr`Rolling back to ${id}`, (o) => rollback(o, id));
  },
};
