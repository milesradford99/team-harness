// Adding a tool: lists by category the vendors that can be connected; for anything else the agent writes a draft and an
// admin confirms it (D-79).

import { tr } from '../../../lang/index.ts';
import { ToolStore } from '../../../tools/index.ts';
import type { Screen, View } from '../context.ts';
import { html } from '../html.ts';
import { systemsOf } from '../repos.ts';
import { copy } from '../ui.ts';
import { CATEGORIES, OFFERS, type Offer } from './catalog.ts';
import { card, pad, tag } from './parts.ts';

const line = (have: Set<string | undefined>) => (o: Offer) =>
  html`<li><div class="grow">${o.title}${o.id && have.has(o.id) && html` ${tag(tr`Already connected`)}`}<div class="soft small">${o.about}</div></div><div class="r"><a class="btn quiet mini" href="${o.href}">${o.href.startsWith('guide/') ? tr`Set up` : tr`Add`}</a></div></li>`;

export const choosePage: View = (w, { rest }): Screen | undefined => {
  if (rest !== 'add') return undefined;
  const tools = new ToolStore(w.state.db).list().map((e) => e.tool.use);
  const have = new Set([...systemsOf(w).map((s) => s.name), ...tools]);
  const listed = CATEGORIES.filter(([id]) => OFFERS.some((o) => o.category === id));
  return {
    title: tr`Add a tool`,
    lead: tr`Choose a system your team uses, prepare an account for it step by step and enter the credential.`,
    at: 'connections',
    up: ['connections', tr`External tools`],
    body: html`${listed.map(([id, title]) => card(title, html`<ul class="rows">${OFFERS.filter((o) => o.category === id).map(line(have))}</ul>`))}
${card(
  tr`Other systems`,
  pad(
    html`<p>${tr`HTTP APIs, official command lines, MCP servers and your team's own scripts can all be connected. Say in a group which system you need; the agent writes the configuration and submits it to the Harness repository, and once it is merged an admin confirms the content and enters the credential.`}</p>${copy(tr`@bot connect Jira for us, so that you can look up and comment on issues`)}`,
  ),
)}`,
  };
};
