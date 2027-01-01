// General settings: settings for the whole service without a page of their own, one per row. What concerns a single bot
// or system is on its own page.
import { settingsFile } from '../../../config/index.ts';
import { tr } from '../../../lang/index.ts';
import { type Screen, settingsOf, type View, type Web } from '../context.ts';
import { type Html, html, type Part, trHtml } from '../html.ts';
import { switcher } from '../language.ts';
import { isLocal } from '../local-harness.ts';
import { outdated } from '../running.ts';
import { press, row, rows } from '../ui.ts';
import { card } from './parts.ts';
import { timezoneRow } from './timezone.ts';
import { tourRow } from './tour.ts';

const go = (href: string, text: string) => html`<a class="btn quiet mini" href="${href}">${text}</a>`;

function harness(w: Web): Html {
  const at = settingsOf(w)?.harness;
  const where: Part = isLocal(at) ? tr`Kept on this machine` : at ? html`<code>${at}</code>` : tr`Not configured yet`;
  return row({
    title: html`<b>${tr`Harness repository`}</b>`,
    note: trHtml`Team rules, skills and notes. ${where}`,
    action: go('guide/harness', at ? tr`Edit` : tr`Set up`),
  });
}

function stream(w: Web): Html | undefined {
  const feishu = settingsOf(w)?.feishu;
  if (!feishu) return undefined;
  const on = feishu.stream !== false;
  return row({
    title: html`<b>${trHtml`Show answers as they are written: ${on ? tr`turned on` : tr`turned off`}`}</b>`,
    note: tr`In Feishu the answer appears while it is being written. When turned off it is shown in parts, which needs fewer calls to the Feishu API.`,
    action: press('stream', on ? tr`Turn off` : tr`Turn on`, { kind: 'quiet mini', with: { on: on ? '' : '1' } }),
  });
}

const spoken = () =>
  row({
    title: html`<b>${tr`Language: English`}</b>`,
    note: tr`For Feishu messages, the admin console and the task page. The service restarts once, and running tasks go on by themselves.`,
    action: switcher(),
  });

export const settingsPage: View = (w): Screen => {
  const streaming = stream(w);
  const tour = tourRow(w);
  return {
    title: tr`General settings`,
    lead: tr`Settings for all bots and groups.`,
    at: 'system',
    body: html`${outdated(w)}${card(tr`Settings`, rows([spoken(), timezoneRow(w), harness(w), ...(streaming ? [streaming] : []), ...(tour ? [tour] : [])]))}
<p class="foot">${trHtml`Data directory: <code>${w.state.dataDir}</code>. Configuration file: <code>${settingsFile(w.state.dataDir)}</code>; direct changes to it take effect automatically.`}</p>`,
  };
};
