// Confirming on a Feishu page: gets a link and waits; once confirmed the app is saved, and the person who confirmed
// becomes the first admin. Creating an app and adding permissions to an existing one work the same way.
import { type FeishuApp, FeishuOffice, type FeishuReport, requestFeishuApp } from '../../channels/index.ts';
import { everyBot } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { change, type FeishuJob, grantsOf, mark, marks, type Part, settingsOf, type Web } from './context.ts';
import { type Html, html, trHtml } from './html.ts';
import { alert, button, form, out, waiting } from './ui.ts';

const APP_NAME = 'Team Harness';

/** Starts waiting. If it already waits for the same thing it goes on; if the link expired it asks for a new one. */
export function askFeishu(w: Web, appId?: string) {
  if (waitingFor(w.feishu, appId)) return;
  w.feishu?.stop.abort();
  const job: FeishuJob = { appId, stop: new AbortController() };
  w.feishu = job;
  follow(job, APP_NAME, (app) => adopt(w, app)).then(() => {
    if (w.feishu === job && !job.problem) w.feishu = undefined;
  });
}

/** It is already waiting for this app and the link is still valid. */
export const waitingFor = (job: FeishuJob | undefined, appId: string | undefined) =>
  job?.appId === appId && !!job && !job.problem && (job.link?.until ?? Number.POSITIVE_INFINITY) > Date.now();

/**
 * Asks Feishu for a link, waits for someone to confirm it and hands over to save. The reason for a failure is kept in
 * job.
 */
export async function follow(job: FeishuJob, name: string, save: (app: FeishuApp) => void | Promise<void>) {
  try {
    const app = await requestFeishuApp({
      ...(job.appId ? { appId: job.appId } : {}),
      name,
      signal: job.stop.signal,
      onLink: (url, until) => {
        job.link = { url, until };
      },
    });
    await save(app);
  } catch (e) {
    job.problem = (e as Error).message;
  }
}

async function adopt(w: Web, app: FeishuApp) {
  useApp(w, app);
  if (app.openId) await welcome(w, app.openId);
}

/**
 * Switches to this app. People are identified by union_id, which is the same in all apps of a company, so admins and
 * authorizations stay (D-88).
 */
export function useApp(w: Web, { appId, appSecret, domain }: Pick<FeishuApp, 'appId' | 'appSecret' | 'domain'>) {
  const { secrets } = w.state;
  const { feishu: old, bots = [] } = settingsOf(w) ?? {};
  const other = bots.find((b) => b.feishu.appId === appId);
  if (other) throw new Error(tr`This app is already used by the bot "${other.name}". Use another app.`);
  const kept = old?.appId === appId ? { ...old, domain: undefined } : undefined;
  if (secrets.get('feishu') !== appSecret) {
    secrets.set({ name: 'feishu' }, appSecret);
    w.applying = true;
  }
  change(w, { channel: 'feishu', feishu: { ...kept, appId, ...(domain ? { domain } : {}) } });
  mark(w, 'skip:feishu', undefined);
  w.report = undefined;
  if (old && old.appId !== appId) mark(w, MOVED, String(Date.now()));
}

const MOVED = 'feishu-moved';
const DAY_MS = 24 * 3600_000;

/**
 * The app was just changed: if it belongs to another company, nobody is recognized any more and the admins have to be
 * chosen again.
 */
export function movedNote(w: Web): Html | undefined {
  if (Date.now() - Number(marks(w).get(MOVED) ?? 0) > DAY_MS) return undefined;
  return alert(
    'warn',
    trHtml`<b>The Feishu app was changed.</b> Admins and authorized members stay the same. If the new app belongs to another company, the previous members cannot be recognized; <a href="guide/feishu?with=me">choose the admins again</a>.`,
  );
}

/** An app was configured, whether or not it is in use now. */
export const hasApp = (w: Web) => officeOf(w) !== undefined;

/** Says what happens before it is changed. */
export const movingNote = () =>
  alert(
    'warn',
    tr`After changing the app, admins and authorized members stay the same and enabled groups need not be enabled again. The bot has to be added to the groups again.`,
  );

/**
 * Whoever confirms in the browser is the person installing it: on the first installation they become an admin right
 * away. Later confirmations only add permissions and do not change the admins.
 * They get a private message first, as only that message tells their number; if Feishu does not give it, they choose
 * themselves on the page.
 */
async function welcome(w: Web, openId: string) {
  const grants = grantsOf(w);
  if (grants.admins().some((a) => a.startsWith('feishu:'))) return;
  const who = await officeOf(w)?.greet(
    openId,
    tr`Team Harness is connected to Feishu and you are its first admin. When members ask for write access or groups ask to be enabled, the approval requests are sent here.`,
  );
  if (!who) return;
  grants.setAdmin(`feishu:${who}`, true);
  mark(w, FIRST, `feishu:${who}`);
}

/** The person who just confirmed in Feishu and became the first admin. */
const FIRST = 'feishu-first';
export const firstAdmin = (w: Web) => marks(w).get(FIRST);

/** Asks Feishu with the app of this bot, or the first one if not given; undefined if it is not configured yet. */
export function officeOf(w: Web, id?: string): FeishuOffice | undefined {
  const s = settingsOf(w);
  const bot = s && everyBot(s).find((b) => b.id === id);
  const appSecret = bot && w.state.secrets.get(bot.feishuKey);
  const feishu = bot?.settings.feishu;
  return feishu && appSecret ? new FeishuOffice({ ...feishu, appSecret }) : undefined;
}

/** Needed each time the Feishu page is opened, so it is not asked again within a few seconds. */
const FRESH_MS = 5000;

/** Which permissions the Feishu app has now; undefined if there is no app yet. */
export function reportOf(w: Web): Promise<FeishuReport> | undefined {
  const office = officeOf(w);
  const key = settingsOf(w)?.feishu?.appId ?? '';
  if (!office) return undefined;
  if (w.report?.key !== key || Date.now() - w.report.at > FRESH_MS) {
    w.report = { at: Date.now(), key, value: office.report() };
    w.report.value.then((r) => r.bot && mark(w, 'bot', r.bot));
  }
  return w.report.value;
}

/** How things are on the Feishu side; the page asks every now and then. */
export const feishuLink: Part = (w) => (w.feishu ? progress(w.feishu, 'feishu-ask') : { go: 'guide/feishu' });

/** Which step it is waiting at; retry: the button for getting a new link after a failure. */
export function progress(job: FeishuJob, retry: string): Html {
  if (job.problem) {
    return html`${alert('bad', job.problem)}${form(retry, tr`Getting the confirmation link`, html`<input type="hidden" name="app" value="${job.appId ?? ''}"><div class="end">${button(tr`Retry`)}</div>`)}`;
  }
  if (!job.link) return waiting(tr`Getting the confirmation link`);
  const minutes = Math.max(1, Math.round((job.link.until - Date.now()) / 60_000));
  return html`<div class="end">${out(job.link.url, job.appId ? tr`Confirm in Feishu` : tr`Create the app in Feishu`, 'btn')}</div>
<p class="aside">${trHtml`Confirm with your account on the Feishu page that opens; this page then continues automatically. The link is valid for ${minutes} minutes.`}</p>`;
}
