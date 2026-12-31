// External tools: which systems and tools agents can use, and which requests keep being denied (D-79). Models and the
// line are under "Bots", the Harness repository is under "General settings".
import { createEgressLog } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { ToolDrafts } from '../../tool-drafts.ts';
import type { Screen, View, Web } from '../context.ts';
import { type Html, html, stamp, table } from '../html.ts';
import { alert } from '../ui.ts';
import { inUse } from './in-use.ts';
import { card, pad } from './parts.ts';

/** Requests that keep being denied: the next thing to connect is probably among them. */
function wanted(w: Web): Html | false {
  const list = createEgressLog(w.state.db).denied(30, 10);
  return (
    list.length > 0 &&
    card(
      tr`Most denied requests in the last 30 days`,
      html`${table(
        [tr`Target`, tr`Host`, tr`#Times`, tr`#Requesters`, tr`Last time`],
        list.map((d) => [
          d.what === d.host
            ? html`<span class="soft">${tr`not recognized`}</span>`
            : d.what.replace(/^read /, tr`Read `).replace(/^write /, tr`Write `),
          html`<code>${d.host}</code>`,
          d.count,
          d.people,
          stamp(d.last),
        ]),
        '',
      )}${pad(html`<p class="soft small">${tr`For access that is needed often, add the system or grant access.`}</p>`)}`,
    )
  );
}

export const connectionsPage: View = async (w): Promise<Screen> => {
  const drafts = new ToolDrafts(w.state.db, w.state.secrets).waiting();
  return {
    title: tr`External tools`,
    lead: tr`The code platforms, business systems and tools agents can use. The service adds the credentials to the requests and never hands them to the agents.`,
    at: 'connections',
    actions: html`<a class="btn" href="connections/add">${tr`Add a tool`}</a>`,
    body: html`${drafts.map((d) => alert('warn', tr`The tool ${d.name} is waiting to be confirmed`, html`<a class="btn quiet mini" href="tools/draft/${d.id}">${tr`View`}</a>`))}
${inUse(w)}${wanted(w)}`,
  };
};
