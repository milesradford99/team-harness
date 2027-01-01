// Background tasks (D-102): long commands and web services run by agents in the background; who started them and until
// when, their logs, changing when they expire, and stopping them.
// The requester starts them in a thread, as they use that person's task and working directory.
import type { BackgroundState } from '../../../contracts/index.ts';
import { backgroundProblem, logTail } from '../../../executor/index.ts';
import { tr } from '../../../lang/index.ts';
import {
  endText,
  FOREVER,
  limitJob,
  type PastJob,
  type PastTurn,
  pastJobs,
  pastTasks,
  stopJob,
  WaitStore,
} from '../../../session/index.ts';
import { botTitle } from '../bots.ts';
import type { Act, Part as Fragment, Screen, View, Web } from '../context.ts';
import { keyOf, turnsOf } from '../data.ts';
import { type Html, html, type Part, table, trHtml, when } from '../html.ts';
import { alert, careful, item, menu, out, poll, press } from '../ui.ts';
import {
  block,
  card,
  chip,
  empty,
  facts,
  filters,
  firstLine,
  Names,
  pad,
  pageOf,
  pager,
  pickOne,
  search,
  toTurn,
} from './parts.ts';

/** Only without a process this long after registration does it count as interrupted; before that it is starting. */
const STARTING_MS = 60_000;
const LOG = { lines: 200, bytes: 64 * 1024 };

const KIND = { run: tr`Long command`, serve: tr`Web service` } as const;
const kindOf = (j: PastJob) => (j.kind === 'serve' ? KIND.serve : KIND.run);
const jobsOf = (w: Web) => pastJobs(new WaitStore(w.state.db));
const jobOf = (w: Web, id: string | null) => jobsOf(w).find((j) => String(j.id) === id);

/** How it is now; the reason if that could not be found out. */
type Seen = BackgroundState | Error;
const look = (w: Web, j: PastJob): Promise<Seen> => w.jobs.look(j.job.key).catch((e: Error) => e);

/** The state and one more sentence. seen is only needed for those still registered. */
export function stateOf(
  j: PastJob,
  seen: Seen | undefined,
  now = Date.now(),
): [tone: 'ok' | 'warn' | 'bad' | 'off', text: string, note?: string] {
  if (j.ended) {
    const { how, said } = j.ended;
    const note = said.replace(/[。.]$/, '');
    if (how === 'dropped') return ['bad', tr`Did not start`, note];
    return ['off', how === 'cancelled' ? tr`Stopped` : tr`Ended`, note];
  }
  if (!seen || seen instanceof Error) return ['warn', tr`Cannot tell`, seen?.message];
  if (seen.state === 'running')
    return j.kind === 'serve' && !j.job.url
      ? ['warn', tr`Not ready`, tr`Port ${j.job.port} does not respond yet`]
      : ['ok', tr`Running`];
  if (seen.state === 'gone' && now - j.createdAt < STARTING_MS) return ['warn', tr`Starting`];
  return ['warn', tr`Exited`, endText(j, seen)];
}

const state = (j: PastJob, seen: Seen | undefined): Html => {
  const [tone, text, note] = stateOf(j, seen);
  return html`${chip(tone, text)}${note && html`<div class="soft small">${note}</div>`}`;
};

/** The address, or the port if there is none yet; long commands have neither. */
const address = ({ job, ended }: PastJob): Html | undefined => {
  if (!job.url) return job.port ? trHtml`Port ${job.port}` : undefined;
  const only = !job.inside && html`<span class="soft">${tr` (only reachable on the server itself)`}</span>`;
  return html`${ended ? job.url : out(job.url, job.url)}${only}`;
};

const WARNING = {
  run: tr`It cannot be resumed once stopped. What was already done is not undone, and the original task does not continue by itself.`,
  serve: tr`The address can no longer be opened once it is stopped. If it is still needed, the requester starts it again in the thread.`,
};
const stopButton = (j: PastJob) =>
  careful(
    tr`Stop`,
    WARNING[j.kind === 'serve' ? 'serve' : 'run'],
    press('background-stop', tr`Stop`, { kind: 'no mini', busy: tr`Stopping`, with: { id: String(j.id) } }),
  );

/** How many more hours to run from now; 0 is without a limit. */
const LIMITS: [hours: string, title: string, note: string][] = [
  ['0', tr`No limit`, tr`Runs until someone stops it`],
  ['168', tr`7 days`, tr`From now, then stops automatically`],
  ['24', tr`24 hours`, tr`From now, then stops automatically`],
];
/** When it expires; can be changed with a click for a web service that is still running. */
function limit(j: PastJob): Part {
  const text = j.until === FOREVER ? tr`No limit` : when(j.until);
  if (j.kind !== 'serve') return text;
  const pick = LIMITS.map(([hours, title, note]) =>
    item('background-limit', title, note, { id: String(j.id), hours }, tr`Changing`),
  );
  return menu(`limit-${j.id}`, tr`Change when "${j.job.name}" expires`, text, html`${pick}`);
}

/**
 * Which thread it was started in: tasks from the front have a name; for others the first message of the thread is the
 * title, as in the task records.
 */
function origins(w: Web, jobs: PastJob[]) {
  const turns = turnsOf(w, { ids: jobs.map((j) => j.turnId) });
  const byId = new Map(turns.map((t) => [t.id, t]));
  const firsts = turnsOf(w, { sessionKeys: turns.map((t) => t.sessionKey), first: true });
  const first = new Map(firsts.map((t) => [t.threadKey, t]));
  const tasks = new Map(pastTasks(w.state.db).map((t) => [t.threadKey, t.title]));
  return {
    names: new Names(w),
    turnOf: (j: PastJob) => byId.get(j.turnId),
    titleOf: (t: PastTurn) => tasks.get(t.threadKey) ?? firstLine((first.get(t.threadKey) ?? t).prompt),
  };
}
type Origins = ReturnType<typeof origins>;

function row(j: PastJob, seen: Seen | undefined, { names, turnOf, titleOf }: Origins): Part[] {
  const t = turnOf(j);
  const url = address(j);
  return [
    html`<a class="clip" href="background/${j.id}">${j.job.name}</a><div class="soft small">${kindOf(j)}</div>${url && html`<div class="small">${url}</div>`}`,
    state(j, seen),
    t ? names.link(keyOf(t.commander)) : '–',
    t
      ? html`<a class="clip" href="${toTurn(t)}">${titleOf(t)}</a><div class="soft small">${names.of(t.group)}</div>`
      : '–',
    j.ended ? html`<span class="keep">${when(j.ended.at)}</span><div class="soft small">${tr`Ended`}</div>` : limit(j),
    !j.ended && stopButton(j),
  ];
}

export const backgroundPage: View = async (w, { q }): Promise<Screen> => {
  const all = jobsOf(w);
  const from = origins(w, all);
  const get = (k: string) => q.get(k)?.trim() ?? '';
  const f = { text: get('text').toLowerCase(), kind: get('kind'), person: get('person'), state: get('state') };
  const personOf = (j: PastJob) => {
    const t = from.turnOf(j);
    return t ? keyOf(t.commander) : '';
  };
  const found = all
    .filter(
      (j) =>
        (!f.kind || j.kind === f.kind) &&
        (!f.person || personOf(j) === f.person) &&
        (!f.state || (f.state === 'ended') === !!j.ended) &&
        `${j.job.name}\n${j.job.command}\n${j.job.port ?? ''}`.toLowerCase().includes(f.text),
    )
    // Those still running come first, the one expiring next at the top; ended ones with the newest first.
    .sort((a, b) =>
      a.ended && b.ended ? b.ended.at - a.ended.at : a.ended || b.ended ? (a.ended ? 1 : -1) : a.until - b.until,
    );
  const { list, at } = pageOf(found, q);
  const seen = await Promise.all(list.map((j) => (j.ended ? undefined : look(w, j))));
  const rows = list.map((j, i) => row(j, seen[i], from));
  const problem = all.length ? undefined : await backgroundProblem();
  const why = problem
    ? tr`This machine cannot run background tasks: ${problem}.`
    : tr`Ask a bot in direct mode in a thread to "run this in the background"; long commands and web services are shown here.`;
  const people = [...new Set(all.map(personOf).filter(Boolean))].map((k): [string, string] => [k, from.names.of(k)]);
  return {
    title: tr`Background tasks`,
    lead: tr`Long commands and web services that agents run in the background. They are started in threads. Click when a web service expires to change it, also to no limit. Kept for 7 days after they end.`,
    at: 'background',
    body: html`${filters(
      'background',
      search('text', get('text'), tr`Search names, commands and ports`),
      pickOne('kind', tr`All types`, Object.entries(KIND), f.kind),
      pickOne('person', tr`All members`, people, f.person),
      pickOne(
        'state',
        tr`All states`,
        [
          ['live', tr`Not ended`],
          ['ended', tr`Ended`],
        ],
        f.state,
      ),
    )}${block(
      table(
        [tr`Name`, tr`Status`, tr`Requester`, tr`Started in`, tr`Expires`, ''],
        rows,
        all.length ? empty(tr`No background tasks match`) : empty(tr`No background tasks yet`, why),
      ),
      found.length > 0 && pager('background', q, at, found.length),
    )}`,
  };
};

const logOf = (w: Web, j: PastJob): Html => {
  const text = logTail(w.jobs.log(j.job.key).file, LOG.lines, LOG.bytes);
  return text ? html`<pre>${text}</pre>` : html`<p class="soft">${tr`No log yet`}</p>`;
};

/** While it is running, fetches the log every now and then; reloads the whole page once it has ended. */
export const backgroundLog: Fragment = (w, { q }) => {
  const j = jobOf(w, q.get('id'));
  return j && !j.ended ? logOf(w, j) : { go: `background${j ? `/${j.id}` : ''}` };
};

export const jobPage: View = async (w, { rest = '' }): Promise<Screen | undefined> => {
  const j = jobOf(w, rest);
  if (!j) return undefined;
  const { names, turnOf, titleOf } = origins(w, [j]);
  const t = turnOf(j);
  const seen = await look(w, j);
  // Those that were not stopped last time.
  const stuck = !!j.ended && !(seen instanceof Error) && seen.state === 'running';
  const about: [string, Part][] = [
    [tr`Status`, state(j, seen)],
    [tr`Type`, kindOf(j)],
    ...(j.kind === 'serve' ? [[tr`Web address`, address(j)] as [string, Part]] : []),
    [tr`Started`, when(j.createdAt)],
    j.ended ? [tr`Ended at`, when(j.ended.at)] : [tr`Expires`, limit(j)],
    ...(t
      ? ([
          [tr`Requester`, names.person(keyOf(t.commander))],
          [tr`Started in`, html`<a href="${toTurn(t)}">${titleOf(t)}</a>`],
          [tr`Group`, names.link(t.group)],
          [tr`Bot`, botTitle(w, t.bot)],
        ] as [string, Part][])
      : []),
    [tr`Working directory`, html`<code>${j.job.dir}</code>`],
    [tr`Command`, html`<pre tabindex="0">${j.job.command}</pre>`],
  ];
  return {
    title: j.job.name,
    at: 'background',
    up: ['background', tr`Background tasks`],
    ...(!j.ended || stuck ? { actions: stopButton(j) } : {}),
    body: html`${stuck && alert('bad', tr`It was unregistered but the process is still running. Stop it again.`)}
${card(tr`Basics`, pad(facts(about)))}
${card(
  tr`Log`,
  pad(
    html`<div class="tail" tabindex="0">${j.ended ? logOf(w, j) : poll(`background-log?id=${j.id}`, logOf(w, j), 5000)}</div>`,
  ),
  tr`Last ${LOG.lines} lines`,
)}`,
  };
};

export const backgroundActs: Record<string, Act> = {
  'background-limit': async (w, f) => {
    const j = jobOf(w, f.get('id'));
    const [hours, title] = LIMITS.find(([h]) => h === f.get('hours')) ?? [];
    if (!hours || j?.kind !== 'serve')
      return { go: 'background', bad: tr`This web service does not exist, or ended more than 7 days ago.` };
    const until = hours === '0' ? FOREVER : Date.now() + Number(hours) * 3600_000;
    try {
      const live = await limitJob(new WaitStore(w.state.db), w.jobs, j, until);
      if (!live) return { bad: tr`"${j.job.name}" has ended. It has to be started again in the thread.` };
      return {
        good: tr`"${j.job.name}": ${hours === '0' ? tr`no longer has a limit` : tr`now runs for ${title} from now`}. The service was not interrupted.`,
      };
    } catch (e) {
      return { bad: tr`Cannot change when "${j.job.name}" expires: ${(e as Error).message}` };
    }
  },
  'background-stop': async (w, f) => {
    const j = jobOf(w, f.get('id'));
    if (!j) return { go: 'background', bad: tr`This background task does not exist, or ended more than 7 days ago.` };
    try {
      const live = await stopJob(new WaitStore(w.state.db), w.jobs, j);
      return {
        good: live
          ? tr`Stopped "${j.job.name}". The card in the thread is updated shortly.`
          : tr`"${j.job.name}" has ended.`,
      };
    } catch (e) {
      return { go: `background/${j.id}`, bad: tr`Cannot stop "${j.job.name}": ${(e as Error).message}` };
    }
  },
};
