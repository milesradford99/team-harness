// Website logins (D-93): installs the browser component and shows that browser on the page, where an admin scans a
// code, types or drags a slider, then checks whether the login worked.
import { type Browser, createBrowser, createToolRunner, type ScreenStep } from '../../../executor/index.ts';
import { tr } from '../../../lang/index.ts';
import { Runs, siteOf, type Tool, ToolStore } from '../../../tools/index.ts';
import { ToolLogins } from '../../tool-logins.ts';
import {
  type Act,
  type Form,
  mark,
  marks,
  type Part,
  type Reply,
  type Screen,
  settingsOf,
  type Web,
} from '../context.ts';
import { type Html, html, trHtml, when } from '../html.ts';
import { alert, careful, press, row, rows, waiting } from '../ui.ts';
import { card, empty, pad } from './parts.ts';

const browserOf = (w: Web): Browser => createBrowser(w.state.dataDir, () => settingsOf(w)?.line?.proxy ?? '');
const storeOf = (w: Web) => new ToolStore(w.state.db);

/** One login of a website. */
interface Place {
  tool: string;
  site: string;
  n: string;
  label: string;
  url: string;
  hosts: string[];
  check: string[];
  /** Only for some subcommands (such as a creator platform): without it the main site still counts as fine. */
  optional?: boolean;
}

const placesOf = (t: Tool): Place[] =>
  t.resources.flatMap((site) => {
    const s = siteOf(t, site);
    return (s?.logins ?? []).map((l, n) => ({
      ...{ tool: t.name, site, n: String(n), url: l.url, check: l.check },
      ...{ label: l.label ?? s?.label ?? site, hosts: s?.browser ?? [] },
      ...(l.commands?.length ? { optional: true } : {}),
    }));
  });

function find(w: Web, tool: string, site: string, n: string): Place | undefined {
  const t = storeOf(w).get(tool)?.tool;
  return t && placesOf(t).find((p) => p.site === site && p.n === n);
}
const asked = (w: Web, f: Form) => find(w, f.get('tool'), f.get('site'), f.get('n'));

const keyOf = (p: Place) => `site:${p.site}:${p.n}`;
const at = (p: Place) => `tools/login/${p.tool}/${p.site}/${p.n}`;
const ids = ({ tool, site, n }: Place) => ({ tool, site, n });

/** The result of the last check; if a later call failed for lack of a login, it counts as no longer valid. */
function stateOf(w: Web, p: Place): { ok: boolean; at: string; paused?: boolean } | undefined {
  const [ok, then = ''] = (marks(w).get(keyOf(p)) ?? '').split('|');
  if (storeOf(w).paused(p.site)) return { ok: false, at: then, paused: true };
  if (!then) return undefined;
  const expired = storeOf(w)
    .calls({ tool: p.tool, limit: 200 })
    .some(
      (c) =>
        c.at > then &&
        c.resource === `tools/${p.tool}/${p.site}` &&
        /需要登录或通过验证|needs a login or verification/.test(c.reason),
    );
  return { ok: ok === 'ok' && !expired, at: then };
}

function line(w: Web, p: Place): Html {
  const now = stateOf(w, p);
  const note = now?.paused
    ? tr`The website asks for a verification, so its use is paused. Open the login screen, complete the verification and then click "Check login"`
    : now
      ? trHtml`${now.ok ? tr`Fine` : tr`Needs to be handled`}, checked at ${when(now.at)}`
      : tr`Not checked yet`;
  const [again, busy] = [{ kind: 'quiet mini', with: ids(p) }, tr`Opening`];
  return row({
    lamp: now ? (now.ok ? 'ok' : 'warn') : 'wait',
    title: p.label,
    note,
    action: html`${press('site-check', tr`Check`, { ...again, busy: tr`Checking` })} ${press('site-open', tr`Open the login screen`, { ...again, busy })}`,
  });
}

/** The present state of each enabled site with a login, for the choice of sites. */
export function siteLoginStates(w: Web, t: Tool): { ready: boolean; states: Map<string, 'ok' | 'warn' | 'wait'> } {
  const states = new Map<string, 'ok' | 'warn' | 'wait'>();
  for (const p of placesOf(t)) {
    const now = stateOf(w, p);
    if (p.optional && !now) continue;
    const next: 'ok' | 'warn' | 'wait' = !now ? 'wait' : now.ok ? 'ok' : 'warn';
    const cur = states.get(p.site);
    if (!cur || next === 'warn' || (cur === 'ok' && next === 'wait')) states.set(p.site, next);
  }
  const b = browserOf(w);
  return { ready: b.supported && b.installed(), states };
}

/** A block on the tool's page; not shown if no website needs a login. */
export function loginCard(w: Web, t: Tool): Html | false {
  const places = placesOf(t);
  if (!places.length) return false;
  const b = browserOf(w);
  if (!b.supported)
    return card(
      tr`Website logins`,
      empty(
        tr`Not supported on this system`,
        tr`The browser component only supports Linux. Sites that need no browser work as usual.`,
      ),
    );
  if (!b.installed()) {
    const go = press('browser-install', tr`Install the browser component`, {
      busy: tr`Downloading and installing, about 210 MB`,
    });
    const names = [...new Set(places.map((p) => siteOf(t, p.site)?.label ?? p.site))].join(tr`, `);
    return card(
      tr`Website logins`,
      empty(
        tr`The browser component is not installed yet`,
        tr`${names}: has to be opened in a browser. It takes about 440 MB of disk space and only runs while in use.`,
        go,
      ),
    );
  }
  const drop = careful(
    tr`Remove the browser component`,
    tr`Afterwards the websites above cannot be used, and all of their logins are deleted for good. Other sites are not affected.`,
    press('browser-remove', tr`Remove`, { kind: 'no mini', busy: tr`Removing` }),
  );
  return card(
    tr`Website logins`,
    html`${pad(html`<p class="soft small">${tr`All groups that can use this tool share the account signed in here. Use an account made for this, not a personal one.`}</p>`)}${rows(places.map((p) => line(w, p)))}${pad(drop)}`,
  );
}

/** The address is `tools/login/<tool>/<site>/<which one>`. */
export function loginPage(w: Web, [tool = '', site = '', n = '']: string[]): Screen | undefined {
  const p = find(w, tool, site, n);
  if (!p) return undefined;
  const open = w.screens.has(keyOf(p));
  const reopen = press('site-open', open ? tr`Open again` : tr`Open the login screen`, {
    ...{ kind: open ? 'quiet' : '', busy: tr`Opening`, with: { ...ids(p), again: '1' } },
  });
  const forget = careful(
    tr`Sign out`,
    tr`The login of ${siteOf(storeOf(w).get(tool)?.tool as Tool, site)?.label} is deleted from this machine and has to be done again.`,
    press('site-forget', tr`Sign out`, { kind: 'no mini', busy: tr`Signing out`, with: ids(p) }),
  );
  const screen = html`<div class="screen" data-screen="part/site-screen?key=${keyOf(p)}" data-input="do/site-input" data-key="${keyOf(p)}" tabindex="0" role="application" aria-label="${tr`Login screen of ${p.label}`}">${waiting(tr`Reading the screen`)}</div>`;
  return {
    title: tr`Login: ${p.label}`,
    at: 'connections',
    up: [`tools/${tool}`, tool],
    lead: tr`This is the browser on the server. You can click, drag, type and paste in it. When the page changes after signing in, the login is checked once automatically; if that did not happen or did not pass, click "Check login".`,
    actions: html`${reopen}${open && press('site-check', tr`Check login`, { busy: tr`Checking`, with: ids(p) })}${forget}`,
    body: open
      ? screen
      : card(
          tr`Login screen`,
          empty(
            tr`The screen is not open`,
            tr`Once it is open, you can scan a code or enter a verification code here.`,
          ),
        ),
  };
}

export const siteScreen: Part = async (w, { q }) => {
  const key = q.get('key') ?? '';
  const id = w.screens.get(key);
  if (!id) return html`${alert('warn', tr`The screen was closed. Open it again.`)}`;
  try {
    const { jpeg, moved } = await browserOf(w).shot(id);
    // The page changed, so the login probably worked: the script on the page clicks "Check login" once. Checking over
    // and over may trigger the website's protection, so it is only this once.
    return html`<img alt="" src="data:image/jpeg;base64,${jpeg}"${moved && html` data-moved`}>`;
  } catch {
    // Someone else may just have opened it again; the new one must not be removed.
    if (w.screens.get(key) === id) w.screens.delete(key);
    return html`${alert('warn', tr`The screen was closed. Open it again.`)}`;
  }
};

/** Only closes this screen; those other admins are looking at stay open. */
async function shut(w: Web, p: Place) {
  const id = w.screens.get(keyOf(p));
  w.screens.delete(keyOf(p));
  if (id) await browserOf(w).close(id);
}

async function check(w: Web, p: Place): Promise<Reply> {
  const t = storeOf(w).get(p.tool)?.tool as Tool;
  const { db, secrets, dataDir } = w.state;
  const runs = new Runs(
    createToolRunner(dataDir, 'cli', () => settingsOf(w)?.line?.proxy ?? ''),
    secrets.forGateway,
    new ToolLogins(db, secrets.logins),
  );
  const r = await runs.exec(t, p.check);
  mark(w, keyOf(p), `${r.ok ? 'ok' : 'bad'}|${new Date().toISOString()}`);
  const store = storeOf(w);
  if (r.ok) store.resume(p.site);
  else if (r.blocked) store.pause(p.site);
  if (!r.ok) {
    const why = r.login ? tr`not signed in, or a verification has to be completed` : r.text.trim().slice(0, 300);
    return { bad: tr`${p.label}: ${why}.` };
  }
  await shut(w, p);
  return { go: `tools/${p.tool}`, good: tr`${p.label} works, effective immediately.` };
}

const NONE: Reply = { bad: tr`This website is not available.` };

export const siteActs: Record<string, Act> = {
  'browser-install': async (w) => {
    await browserOf(w).install();
    return { good: tr`The browser component was installed.` };
  },
  'browser-remove': async (w) => {
    await browserOf(w).remove();
    w.screens.clear();
    for (const key of marks(w).keys()) if (key.startsWith('site:')) mark(w, key, undefined);
    return { good: tr`The browser component and the logins were deleted.` };
  },
  'site-open': async (w, f) => {
    const p = asked(w, f);
    if (!p) return NONE;
    const b = browserOf(w);
    const now = w.screens.get(keyOf(p));
    // If another admin has the same one open, both look at it without interruption; a new one is only opened if the
    // screen is gone or "Open again" was clicked.
    const alive = () =>
      b.shot(now as string).then(
        () => true,
        () => false,
      );
    if (now && !f.get('again') && (await alive())) return { go: at(p) };
    await shut(w, p);
    const { id } = await b.open({ hosts: p.hosts, url: p.url });
    w.screens.set(keyOf(p), id);
    return { go: at(p) };
  },
  /** Only called by the script on the page, with a series of actions on the screen. */
  'site-input': async (w, f) => {
    const id = w.screens.get(f.get('key'));
    if (id) await browserOf(w).input(id, JSON.parse(f.get('steps')) as ScreenStep[]);
    return {};
  },
  'site-check': (w, f) => {
    const p = asked(w, f);
    return p ? check(w, p) : NONE;
  },
  'site-forget': async (w, f) => {
    const p = asked(w, f);
    if (!p) return NONE;
    await browserOf(w).forget(p.hosts);
    storeOf(w).resume(p.site);
    // All logins of the same website sign out together.
    for (const key of w.screens.keys()) if (key.startsWith(`site:${p.site}:`)) w.screens.delete(key);
    for (const key of marks(w).keys()) if (key.startsWith(`site:${p.site}:`)) mark(w, key, undefined);
    return { go: `tools/${p.tool}`, good: tr`Signed out of ${p.label}.` };
  },
};
