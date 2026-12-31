// The other choice in the step for the model (D-114): runs a small model on this machine to try things out, without an
// API key. It is not the default and has to be chosen.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:net';
import { type Accounts, firstBot, localModel, localModelRun, newAccountId, type Settings } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { needAgent } from '../repairs.ts';
import { tryKey } from './account-form.ts';
import { accountOf, accountsOf, dropAccount } from './accounts.ts';
import { type Act, change, type LocalJob, mark, type Part, settingsOf, type Web } from './context.ts';
import { after } from './guide.ts';
import { type Html, html } from './html.ts';
import { enter, entering, modeOf } from './mode-step.ts';
import { alert, aside, button, form, head, poll, press, row, rows, select, sheet, waiting } from './ui.ts';

const { DOWNLOAD_SIZE, download, isDownloaded, MODEL_HOSTS, MODEL_NAME, MODEL_TITLE, removeLocal, whyNotLocal } =
  localModel;
const { answering, LOCAL_WINDOW, localUrl, savedLocal, saveLocal, startLocal, usesLocal } = localModelRun;

const AT = 'guide/model?with=local';
const running = (w: Web) => w.local !== undefined && w.local.failed === undefined;

/** The small local model is in use. */
export const usesSmall = (w: Web) => usesLocal(settingsOf(w), w.state.dataDir);

/** Shown below the form for the key while no model is set up yet. */
export const localLink = (w: Web) =>
  modeOf(w) === undefined && html`<a href="${AT}">${tr`No API key? Try it with a small local model first`}</a>`;

const about = (w: Web) =>
  rows([
    row({
      title: isDownloaded(w.state.dataDir) ? tr`The files are downloaded` : tr`A download of about ${DOWNLOAD_SIZE}`,
      note: tr`If interrupted, it can be continued`,
    }),
    row({
      title: tr`Uses about 7 GB of memory while running`,
      note: tr`Stops automatically once another model is used; the files can be deleted on the overview`,
    }),
    row({
      title: tr`About half a minute per answer with a graphics card, over a minute without`,
      note: tr`Later messages are a little faster. Only one task is answered at a time, the others wait`,
    }),
    row({
      title: tr`Only suitable for trying it out`,
      note: tr`It can answer questions, read and write files and run simple commands. It makes mistakes in harder tasks, so check its answers. For real use, change to another model`,
    }),
  ]);

export function localPage(w: Web): Html {
  const title = head(
    tr`Try it with a small local model`,
    tr`${MODEL_TITLE} runs on this machine. It needs no API key, and conversations are not sent to a model provider.`,
  );
  const back = aside(html`<a href="guide/model?with=anthropic">${tr`Go back and enter an API key`}</a>`);
  if (running(w)) return html`${title}${sheet(poll('local', progress(w.local as LocalJob), 1000))}`;
  const why = whyNotLocal(w.state.dataDir) ?? lineProblem(settingsOf(w));
  if (why) return html`${title}${alert('warn', why)}${back}`;
  const sources: [string, string][] = [['', tr`Choose the faster one automatically`], ...MODEL_HOSTS];
  const start = form(
    'local-start',
    tr`Starting now`,
    !isDownloaded(w.state.dataDir) && select('from', tr`Where to download the model from`, sources),
    html`<div class="end">${button(isDownloaded(w.state.dataDir) ? tr`Start using it` : tr`Download and use it`)}</div>`,
  );
  return html`${title}${w.local?.failed && alert('bad', w.local.failed)}${sheet(about(w), start)}${back}`;
}

/** Requests sent through the line cannot reach this machine. */
const lineProblem = (s: Settings | undefined) =>
  s?.line && s.useLine !== false
    ? tr`The network line is enabled, so model requests cannot reach this machine. Disable the line first or enter an API key.`
    : undefined;

function progress(job: LocalJob): Html {
  if (job.done >= 1) return waiting(tr`Starting and verifying the model, about 1 minute`);
  const percent = Math.floor(job.done * 100);
  return html`${waiting(tr`Downloading, ${percent}% done. You can close this page, but keep the terminal running`)}<div class="end">${press('local-stop', tr`Cancel`, { kind: 'quiet' })}</div>`;
}

/**
 * How far it is; when done goes to the next step, and if it failed goes back to the page that explains it and says why.
 */
export const localPart: Part = (w) => {
  const job = w.local;
  if (job && running(w)) return progress(job);
  return job
    ? { go: AT }
    : { go: after(w, 'model'), good: tr`${MODEL_TITLE} is ready. You can change the model at any time under "Bots".` };
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

/**
 * Registered as an ordinary API key account with a random password, so other users on the same machine cannot use it.
 */
async function register(w: Web): Promise<{ id: string; key: string; add: Accounts }> {
  const { dataDir } = w.state;
  const old = savedLocal(dataDir);
  const all = accountsOf(w);
  const kept = old && w.state.secrets.get(old.account);
  if (old && kept && all[old.account]) return { id: old.account, key: kept, add: {} };
  const id = newAccountId('key', all);
  const port = await freePort();
  saveLocal(dataDir, { ...(old?.cpu ? { cpu: true } : {}), account: id, port });
  const account = { type: 'key', name: tr`Small local model`, url: localUrl(port), auth: 'x-api-key' } as const;
  return { id, key: randomBytes(24).toString('hex'), add: { [id]: account } };
}

async function prepare(w: Web, job: LocalJob, from: string | undefined) {
  const { dataDir } = w.state;
  const onProgress = (done: number) => {
    job.done = Math.min(done, 0.99);
  };
  // Claude Code sends system messages in the middle of a conversation, which this model does not accept; Pi works and
  // has the shortest prompt. Says so first if it cannot be installed instead of downloading the model for nothing.
  await needAgent('pi');
  await download(dataDir, { signal: job.stop.signal, onProgress, from });
  job.done = 1;
  const { id, key, add } = await register(w);
  const model = { account: id, name: MODEL_NAME, context: LOCAL_WINDOW };
  const next: Settings = { ...entering(w, 'sandbox', model, add), agent: 'pi' };
  const { port } = savedLocal(dataDir) as { port: number };
  // If the service is already running it, no second one is started.
  const own = (await answering(port, key)) ? undefined : await startLocal(dataDir, key);
  try {
    const r = await tryKey(w, firstBot(next), { model, key });
    if ('bad' in r) throw new Error(r.bad);
  } finally {
    // For real use the service starts it.
    await own?.stop();
  }
  job.stop.signal.throwIfAborted();
  enter(w, 'sandbox', model, add);
  change(w, { agent: 'pi', direct: undefined, model: { ...model, images: false }, accounts: next.accounts });
  mark(w, 'model-ok', String(Date.now()));
}

export const localActs: Record<string, Act> = {
  'local-start': (w, f) => {
    if (running(w)) return { go: AT };
    const bad = whyNotLocal(w.state.dataDir) ?? lineProblem(settingsOf(w));
    if (bad) return { bad, go: AT };
    const job: LocalJob = { done: 0, stop: new AbortController() };
    w.local = job;
    const from = MODEL_HOSTS.find(([host]) => host === f.get('from'))?.[0];
    prepare(w, job, from).then(
      () => {
        w.local = undefined;
      },
      (e: Error) => {
        job.failed = job.stop.signal.aborted ? tr`Canceled; what was downloaded is kept.` : e.message;
      },
    );
    return { go: AT };
  },
  'local-stop': (w) => {
    w.local?.stop.abort();
    return { go: AT };
  },
  'local-remove': async (w) => {
    if (usesLocal(settingsOf(w), w.state.dataDir))
      return { bad: tr`There are still bots using the small local model. Change their model first.` };
    // The account can only connect to this model and is useless without it.
    const account = savedLocal(w.state.dataDir)?.account;
    const why = account && accountOf(w, account) && (await dropAccount(w, account));
    if (why) return { bad: why };
    removeLocal(w.state.dataDir);
    return { good: tr`The files and the account of the small local model were deleted.` };
  },
};

/**
 * For the overview, to look at when there is time: a reminder to change the model if the small one is still in use, and
 * deleting its files if it is not.
 */
export function localRow(w: Web): Html[] {
  const { dataDir } = w.state;
  if (!isDownloaded(dataDir)) return [];
  if (usesLocal(settingsOf(w), dataDir)) {
    const note = tr`It is only suitable for trying things out and makes mistakes in harder tasks. Once you enter an API key you can change to a real model`;
    const action = html`<a class="btn quiet mini" href="guide/model?with=anthropic">${tr`Change the model`}</a>`;
    return [row({ lamp: 'wait', title: tr`The small local model is in use`, note, action })];
  }
  const action = press('local-remove', tr`Delete the files`, { kind: 'quiet mini', busy: tr`Deleting` });
  return [
    row({
      lamp: 'wait',
      title: tr`The small local model is no longer used`,
      note: tr`Its files take up about ${DOWNLOAD_SIZE}`,
      action,
    }),
  ];
}
