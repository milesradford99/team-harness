// The network line (D-77): an agent's requests to the model leave through a VPN and optionally an ISP. It is tested
// first and enabled once the exit is known. Reached from "Models" and "Connections".

import { outside } from '../../computers/index.ts';
import {
  type Bot,
  everyBot,
  firstBot,
  type LineSettings,
  type OwnSettings,
  parseSettings,
  type Settings,
} from '../../config/index.ts';
import type { Exit } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { applyAgain } from '../applied.ts';
import { checkUrl, ISP_KEY, type LineDraft, providerDomains, readLineNow, tryLine } from '../line.ts';
import { readPulse } from '../pulse.ts';
import { hrefOf } from './bot-edit.ts';
import { botsOf } from './bots.ts';
import {
  type Act,
  change,
  type Form,
  mark,
  marks,
  type Reply,
  settingsOf,
  type View,
  type Visit,
  type Web,
} from './context.ts';
import { FIRST } from './data.ts';
import { type Html, html, trHtml, when } from './html.ts';
import { finished } from './layout.ts';
import { listed, sampleOf, type Trouble, troubleOf } from './line-check.ts';
import { lineRow } from './line-switch.ts';
import { planned, switching, switchingNote } from './mode-step.ts';
import { area, button, careful, field, form, head, more, press, row, rows, sheet } from './ui.ts';

/** A line that was tested but is not enabled yet. */
export interface TriedLine {
  line: LineDraft;
  password: string | undefined;
  direct: boolean;
  /** If they arrived through "Switch to direct mode" of a bot, goes back there once it is enabled. */
  back?: string | undefined;
  exit: Exit;
}

const LAST = 'line-last';
const PATH = 'guide/line';

const last = (w: Web): LineDraft | undefined => JSON.parse(marks(w).get(LAST) ?? 'null') ?? undefined;
const place = ({ ip, region }: Exit) => trHtml`<b>${ip}</b> (${region})`;

/** Already in direct mode, or coming from the page of direct mode: it can be set up before switching, too. */
const inDirect = (w: Web, asked: boolean) => asked || planned(w)?.direct !== undefined;
/** The page of the line, coming from a bot. */
const pathOf = (direct: boolean, back?: string) =>
  direct ? `${PATH}?with=direct${back ? `&back=${back}` : ''}` : PATH;
/** The configuration used for the defaults. */
function settingsFor(w: Web, direct: boolean): Settings {
  const { model, ...s } = planned(w) ?? { channel: 'terminal' as const };
  return { ...s, ...(direct ? { direct: s.direct ?? {} } : model ? { model } : {}) };
}

/** In a virtual machine, 127.0.0.1 on this page means the computer outside, where the VPN software runs (D-122). */
const LOOPBACK = /^(http:\/\/)(?:127\.0\.0\.1|\[::1\]|localhost)(?=[:/]|$)/i;
function proxyFrom(typed: string): string {
  const url = /^\w+:\/\//.test(typed) ? typed : `http://${typed}`;
  const o = outside();
  return o ? url.replace(LOOPBACK, `$1${o.loopback}`) : url;
}
function proxyShown(saved: string): string {
  const [at, o] = [saved.replace(/^http:\/\//, ''), outside()];
  return o && at.startsWith(`${o.loopback}:`) ? at.replace(o.loopback, '127.0.0.1') : at;
}

function read(
  f: Form,
  s: OwnSettings,
  direct: OwnSettings | undefined,
): { line: LineDraft; password: string | undefined } {
  const proxy = f.get('proxy');
  const [host, port, user] = [f.get('isp-host'), f.get('isp-port'), f.get('isp-user')];
  const domains = f
    .get('domains')
    .toLowerCase()
    .split(/[\s,，、]+/)
    .filter(Boolean);
  const line: LineDraft = {
    proxy: proxyFrom(proxy),
    ...(host ? { isp: { host, port: Number(port), ...(user ? { user } : {}) } } : {}),
  };
  if (f.get('check') && f.get('check') !== checkUrl(s, line)) line.check = f.get('check');
  if (direct && domains.length && domains.join() !== providerDomains(direct, line).join()) line.domains = domains;
  // Uses the same checks as the configuration file; there is no exit yet, so a placeholder is filled in.
  parseSettings({ channel: 'terminal', direct: {}, line: { ...line, exit: { ip: '-', region: '-' } } });
  return { line, password: f.get('isp-password') || undefined };
}

const testLine: Act = async (w, f) => {
  const direct = inDirect(w, f.get('direct') === '1');
  const keep = f.keep('proxy', 'isp-host', 'isp-port', 'isp-user', 'check', 'domains');
  const back = f.get('back');
  const go = pathOf(direct, back);
  w.line = undefined;
  try {
    const all = settingsFor(w, direct);
    const s = sampleOf(w, all);
    const { line, password = w.draft?.line?.password } = read(f, s, listed(w, all));
    w.line = { line, password, direct, back, exit: await tryLine(w.state, s, line, password) };
    return { go };
  } catch (e) {
    return { go, bad: (e as Error).message, keep };
  }
};

const enableLine: Act = async (w) => {
  if (!w.line) return { go: PATH, bad: tr`Test the line first.` };
  const { line: draft, password, exit, direct, back } = w.line;
  const { secrets } = w.state;
  const line: LineSettings = { ...draft, exit };
  const next = direct ? 'guide/model?with=direct' : 'guide/model';
  if (switching(w) && w.draft) {
    // Not switched to direct mode yet: only noted, without touching the line sandbox mode is using.
    w.draft.line = { value: line, password };
    w.line = undefined;
    return { go: next, good: tr`The line is confirmed and will be enabled together with direct mode.` };
  }
  const saved = settingsOf(w);
  const old = secrets.get(ISP_KEY);
  if (password) secrets.set({ name: ISP_KEY }, password);
  // If the model has not been verified yet, it is verified together with this when the model is saved.
  const problem = saved && marks(w).has('model-ok') ? await troubleOf(w, saved, line) : undefined;
  if (problem && !problem.reached) {
    if (password && old) secrets.set({ name: ISP_KEY }, old);
    return { bad: tr`The line was not enabled: ${problem.text}` };
  }
  w.line = undefined;
  mark(w, LAST, JSON.stringify(draft));
  if (!saved) {
    w.fresh.line = line;
    return { go: next, good: tr`The line is confirmed and will be enabled when the model is saved.` };
  }
  change(w, { line });
  // Connects again even if nothing changed: if it was disabled because a request did not go through the line,
  // confirming here brings it back.
  applyAgain(w.state.db);
  w.applying = true;
  const good = tr`The network line is enabled, exit ${exit.ip} (${exit.region}).`;
  if (problem) return repair(w, problem, good, next);
  if (!finished(w)) return { go: next, good };
  const bot = back ? botsOf(w).find((b) => hrefOf(b.id) === `bots/${back}`) : undefined;
  return { go: bot ? `${hrefOf(bot.id)}?run=direct` : PATH, good };
};

/** The line is enabled, but the login or key of a bot is wrong: goes to its settings. */
function repair(w: Web, { bot: { id, settings }, text }: Trouble, good: string, next: string): Reply {
  if (!id) mark(w, 'model-ok', undefined);
  const how = settings.direct
    ? tr`sign in again and verify once more`
    : tr`change the API key or model and verify once more`;
  // Logins are on the page of the account; everything else is changed in the settings of the bot.
  const { account } = settings.direct ?? {};
  const fix = account ? `accounts/${account}` : hrefOf(id);
  return { go: finished(w) ? fix : next, bad: tr`${good} But the model could not be verified; ${how}. ${text}` };
}

const disableLine: Act = (w) => {
  w.fresh.line = undefined;
  if (switching(w) && w.draft) {
    w.draft.line = { value: undefined };
    return {
      go: `${PATH}?with=direct`,
      good: tr`After switching to direct mode, no network line is used. The current sandbox mode is not affected.`,
    };
  }
  if (settingsOf(w)?.line) change(w, { line: undefined });
  return { go: PATH, good: tr`The network line is disabled. Model requests now leave directly from this machine.` };
};

export const lineActs: Record<string, Act> = { 'line-test': testLine, 'line-on': enableLine, 'line-off': disableLine };

function current(w: Web, line: LineSettings): Html {
  // While switching, no service uses it yet; if the service is not running, what is left is an earlier result.
  const now = !switching(w) && readPulse(w.state.db) ? readLineNow(w.state.db) : undefined;
  const bad = now?.problem !== undefined;
  const checked = now
    ? html`${trHtml`Checked ${when(now.at)}: `}${bad ? now.problem : now.exit ? trHtml`exit ${place(now.exit)}` : ''}`
    : switching(w)
      ? tr`The exit is checked once you have switched to direct mode.`
      : tr`The exit is checked once the service has started.`;
  const direct = now?.direct ?? [];
  return sheet(
    rows([
      row({
        lamp: !now ? 'wait' : now.stopped ? 'bad' : bad ? 'warn' : 'ok',
        title: trHtml`${switching(w) ? tr`To be enabled when switching` : tr`Enabled`}, confirmed exit ${place(line.exit)}`,
        note: checked,
      }),
    ]),
    direct.length > 0 &&
      more(
        tr`Hosts not reached through the line recently (${direct.length})`,
        html`<p class="soft small">${tr`It is normal for websites that tasks visited to appear here. If a domain of a model provider is among them, add it to the list below.`}</p><p class="small">${direct.map((h) => html`<code>${h}</code> `)}</p>`,
      ),
    careful(
      tr`Disable the network line`,
      tr`Once it is disabled, model requests leave directly from the network of this machine, and the model provider sees its address.`,
      press('line-off', tr`Disable`, { kind: 'no mini', busy: tr`Disabling` }),
    ),
  );
}

function tried(t: TriedLine): Html {
  return sheet(
    html`<h2>${tr`The test passed`}</h2><p>${trHtml`The exit the model provider sees is ${place(t.exit)}.`}</p><p class="soft small">${
      t.line.isp
        ? tr`Once it is enabled, model requests are disabled if the exit IP changes.`
        : tr`Once it is enabled, model requests are disabled if the region of the exit changes. Without an ISP, the IP may change when the VPN switches to another node.`
    }</p>`,
    form(
      'line-on',
      tr`Verifying one bot after the other, up to 1 minute each`,
      html`<div class="end">${button(tr`Confirm the exit and enable it`)}</div>`,
    ),
  );
}

/** Which bots use this line, with a switch for each. */
const whose = (w: Web, s: Settings) =>
  sheet(html`<h2>${tr`Which bots go through the line`}</h2>${rows(everyBot(s).map((b) => lineRow(w, b.id, true)))}`);

/** When the model has to be reached through a particular exit, the network line is set up first (D-77). */
export function lineLink(w: Web, direct: boolean, b?: Bot): Html {
  const s = direct ? planned(w) : settingsOf(w);
  const line = s?.line ?? w.fresh.line;
  const off = s?.line && (b ? b.settings.useLine === false : !firstBot(s).settings.line);
  const now = off
    ? tr`Set up, but turned off for this bot; its model requests leave directly from this machine`
    : line
      ? tr`Enabled, exit ${line.exit.ip} (${line.exit.region})`
      : tr`Not enabled; model requests leave directly from this machine`;
  const action = html`<a class="btn quiet mini" href="${pathOf(direct, b && (b.id ?? FIRST))}">${line ? tr`View` : tr`Set up`}</a>`;
  return sheet(rows([row({ title: tr`Network line`, note: now, action })]));
}

function fieldsOf(w: Web, all: Settings, was: LineDraft | undefined, { keep, q }: Visit): Html {
  const [s, direct] = [sampleOf(w, all), listed(w, all)];
  const isp = was?.isp;
  const had = (w.draft?.line?.password ?? w.state.secrets.get(ISP_KEY)) !== undefined;
  const base = { proxy: '', ...was };
  return html`<input type="hidden" name="direct" value="${all.direct ? '1' : ''}"><input type="hidden" name="back" value="${q.get('back') ?? ''}">
${field('proxy', tr`Local proxy address of the VPN`, { value: keep.proxy ?? (was && proxyShown(was.proxy)), placeholder: '127.0.0.1:7890', required: true, hint: tr`The "HTTP proxy" or "mixed proxy" port of the VPN software. Keep the VPN software running.` })}
<h2>${tr`ISP exit (optional)`}</h2><p class="soft small">${tr`If filled in, requests go through the VPN to this ISP and from there to the model provider. If the ISP is not available, requests fail instead of using the exit of the VPN.`}</p>
${field('isp-host', tr`SOCKS5 host`, { value: keep['isp-host'] ?? isp?.host, placeholder: tr`Leave empty to use no ISP` })}
${field('isp-port', tr`Port`, { value: keep['isp-port'] ?? (isp && String(isp.port)), type: 'number' })}
${field('isp-user', tr`Account (user name)`, { value: keep['isp-user'] ?? isp?.user })}
${field('isp-password', tr`Password`, { secret: true, placeholder: had ? tr`Saved; leave empty to keep it` : '' })}
${more(
  tr`Advanced settings`,
  field('check', tr`Address for looking up the exit`, {
    value: keep.check ?? checkUrl(s, base),
    hint: tr`It has to return the two lines ip= and loc=. If the VPN routes by domain, it should follow the same rule as the model provider.`,
  }),
  direct &&
    area('domains', tr`Domains that go through the line`, {
      value: keep.domains ?? providerDomains(direct, base).join('\n'),
      hint: tr`One per line, including their subdomains. If you use another model provider, enter its domains.`,
    }),
)}`;
}

export const lineStep: View = (w, v) => {
  const direct = inDirect(w, v.q.get('with') === 'direct' || w.line?.direct === true);
  const s = settingsFor(w, direct);
  const on = s.line ?? w.fresh.line;
  const was: LineDraft | undefined = w.line?.line ?? on ?? last(w);
  const many = !switching(w) && everyBot(s).length > 1;
  const body = html`${head(tr`Network line`, tr`An agent's requests to the model leave through the exit you choose. Opening web pages, downloading dependencies and other requests of a task are not affected.`)}${switching(w) && switchingNote()}
${on && current(w, on)}${on && many && whose(w, s)}${w.line && tried(w.line)}
${sheet(form('line-test', tr`Testing, up to 1 minute`, fieldsOf(w, s, was, v), html`<div class="end">${button(tr`Test the line`, w.line ? 'quiet' : '')}</div>`))}
${listed(w, s) && sheet(html`<p class="soft small">${tr`Direct mode relies on the agent respecting the proxy settings. In every task Team Harness checks whether model requests went through the line; if not, it stops the task and accepts no new ones, but the system cannot enforce it as it does in sandbox mode.`}</p>`)}`;
  return { title: tr`Network line`, at: PATH, body };
};
