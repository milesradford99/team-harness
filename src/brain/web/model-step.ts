// Step two: setting up the model. Uses a registered API key, or chooses a provider and adds a new one, verified on the
// spot; direct mode is in direct-step.ts.
import { firstBot, whyDirect } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { boxedIn, boxedSelect, KEY_KEEP, keyFields, keyIn, tryKey } from './account-form.ts';
import { type Act, change, mark, marks, settingsOf, type View, type Visit, type Web } from './context.ts';
import { directPage } from './direct-step.ts';
import { after } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { lineLink } from './line-step.ts';
import { localLink, localPage } from './local-step.ts';
import {
  canSwitch,
  effects,
  enter,
  entering,
  MODES,
  modeOf,
  sandboxMissing,
  switching,
  switchSheet,
} from './mode-step.ts';
import { modelSheet } from './model-choice.ts';
import { alert, aside, button, form, head, next, sheet } from './ui.ts';

function keyPage(w: Web, { q, keep, origin }: Visit): Html {
  const title = head(tr`Sandbox mode`, tr`The agent runs in a sandbox, and writing needs authorization.`);
  const missing = sandboxMissing(w);
  if (missing) return html`${title}${missing}`;
  if (canSwitch(w, 'sandbox') && !q.has('edit')) return html`${title}${switchSheet(w, 'sandbox')}`;
  const moving = modeOf(w) === 'direct';
  const edit = q.has('edit') ? 'edit=1&' : '';
  const ok = !moving && marks(w).has('model-ok');
  // When switching back from direct mode, what was entered before is filled in again. If it is already set up, only the
  // key is left here, as the model is changed in a separate part above.
  const old = entering(w, 'sandbox');
  const current = old.model;
  const using = settingsOf(w)?.agent;
  const agent = whyDirect(using) && boxedSelect(using, keep.agent || (current && (old.agent ?? 'claude-code')));
  const { pick, fields, same } = keyFields(
    w,
    { who: 'first', current, at: `guide/model?${edit}`, fixed: ok },
    { q, keep, origin },
  );
  return html`${head(tr`Set up the model`, tr`The API key is only stored on this machine and cannot be read by agents in the sandbox.`)}${moving && alert('warn', tr`Direct mode is still in use. It only switches to sandbox mode once the model is verified.`)}${moving && sheet(html`<h2>${tr`What changes after the switch`}</h2>`, effects(w, 'sandbox'))}${same && !moving && modelSheet()}${pick}
${sheet(form('model-save', tr`Verifying, up to 1 minute`, agent, fields, html`<div class="end">${button(same && ok ? tr`Verify again` : tr`Verify and continue`)}</div>`))}${same && ok ? next(after(w, 'model'), tr`Next`) : ''}
${lineLink(w, false)}
${aside(localLink(w), moving ? html`<a href="guide/model?with=direct">${tr`Keep using direct mode`}</a>` : html`<span>${trHtml`<a href="guide/model?with=direct">Without an API key: use a Claude account, a Google account or the agent on this machine (direct mode)</a>. Antigravity only supports direct mode.`}</span>`)}`;
}

/** Switching back from direct mode, filled in before but not passed this time: shows the form right away. */
const EDIT = 'guide/model?with=anthropic&edit=1';

export const saveModel: Act = async (w, f) => {
  const keep = f.keep(...KEY_KEEP, 'agent');
  // In direct mode without a working sandbox it does not switch: there would be no way back and neither mode would
  // work.
  if (sandboxMissing(w))
    return {
      bad: tr`The configuration was not saved: the sandbox of this machine did not pass the checks.`,
      go: 'guide/model?with=anthropic',
    };
  const moving = modeOf(w) === 'direct';
  // What is in use stays; what was entered is kept, as mostly just the name of the model was wrong and it need not all
  // be copied again.
  const again = (bad: string) => ({
    bad: tr`The configuration was not saved. ${bad}`,
    keep,
    ...(moving ? { go: EDIT } : {}),
  });
  const picked = keyIn(w, f, 'first');
  if ('bad' in picked) return again(picked.bad);
  const { model, add } = picked;
  let next = entering(w, 'sandbox', model, add);
  if (whyDirect(settingsOf(w)?.agent)) {
    try {
      next = { ...next, agent: boxedIn(f) };
    } catch (e) {
      return again((e as Error).message);
    }
  }
  const r = await tryKey(w, firstBot(next), picked);
  if ('bad' in r) return again(r.bad);
  enter(w, 'sandbox', model, add);
  change(w, { agent: next.agent, direct: undefined, model: r.model, accounts: next.accounts });
  mark(w, 'model-ok', String(Date.now()));
  return {
    go: after(w, 'model'),
    good: moving ? tr`${r.good} Switched to ${MODES.sandbox}.` : r.good,
  };
};

export const modelStep: View = async (w, v) => {
  const now = settingsOf(w)?.direct !== undefined || switching(w);
  const direct = v.q.get('with') === 'direct' || (now && !v.q.has('with'));
  const body = v.q.get('with') === 'local' ? localPage(w) : direct ? await directPage(w, v) : keyPage(w, v);
  return { title: tr`Model`, at: 'guide/model', body };
};
