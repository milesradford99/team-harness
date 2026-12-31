// The frame of a whole page. Until the installation is complete it is the wizard, with the steps on the left and the
// content on the right; afterwards it is the admin console (console/frame.ts), whose style is then also used for
// changing a connection.

import { locale, tr } from '../../lang/index.ts';
import { CLIENT } from './client.ts';
import { frame } from './console/frame.ts';
import { STYLE as CONSOLE } from './console/style.ts';
import { marks, type Reply, type Screen, type Web } from './context.ts';
import { type Step, stepsOf } from './guide.ts';
import { Html, html, trHtml } from './html.ts';
import { favicon, icon, logo } from './icons.ts';
import { switcher } from './language.ts';
import { STYLE as GUIDE } from './style.ts';
import { alert } from './ui.ts';

const flash = ({ good, bad }: Reply) => html`${good && alert('ok', good)}${bad && alert('bad', bad)}`;

/** The language can only be switched at the first steps: some of what is done later is only kept in this process. */
function guide(w: Web, s: Screen, said: Html): Html {
  const at = s.at.replace('guide/', '');
  const steps = stepsOf(w);
  const i = steps.findIndex((x) => x.id === at);
  const item = (x: Step, n: number) =>
    html`<li class="${x.state}"><a href="guide/${x.id}"${x.id === at && html` aria-current="step"`}><i>${x.state === 'done' ? icon('check') : n + 1}</i><span>${x.name}</span>${x.state === 'skip' && html`<small>${tr`Skipped`}</small>`}${x.state === 'done' && html`<span class="vh">${tr`Done`}</span>`}</a></li>`;
  return html`<div class="bar">${logo}Team Harness<span>${tr`Setup wizard`}</span>${['machine', 'model'].includes(at) && !w.local && html`<div class="right">${switcher(at)}</div>`}</div>
<div class="shell"><nav class="stepper" aria-label="${tr`Setup steps`}"><ol>${steps.map(item)}</ol>${i >= 0 && html`<p class="at">${trHtml`Step ${i + 1} of ${steps.length}: ${steps[i]?.name}`}</p>`}</nav><main>${said}${s.body}</main></div>`;
}

export const finished = (w: Web) => marks(w).has('finished');

interface Shown {
  base: string;
  nonce: string;
}

const whole = (title: string, o: Shown, style: string, body: Html) =>
  html`<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<base href="${o.base}"><title>${title} · Team Harness</title><link rel="icon" href="${favicon}"><style>${new Html(style)}</style>
<script nonce="${o.nonce}" type="module">${new Html(CLIENT)}</script></head><body>
${body}</body></html>`.text;

export function page(w: Web, s: Screen, o: Shown & { said?: Reply | undefined }): string {
  const said = o.said ? flash(o.said) : html``;
  return finished(w) ? whole(s.title, o, CONSOLE, frame(w, s, said)) : whole(s.title, o, GUIDE, guide(w, s, said));
}

/** After uninstalling: reads nothing from the data directory, which may be deleted, and leads nowhere. */
export const lastPage = (s: Screen, o: Shown): string =>
  whole(
    s.title,
    o,
    GUIDE,
    html`<div class="bar">${logo}Team Harness</div><div class="shell"><div></div><main>${s.body}</main></div>`,
  );
