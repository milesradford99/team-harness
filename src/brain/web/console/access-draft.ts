// A connection configuration drafted by an agent, with all its changes (D-57, D-112); warnings and buttons are the same
// as on the private card, without the limit on its length.

import { tr } from '../../../lang/index.ts';
import type { Screen, Web } from '../context.ts';
import { html } from '../html.ts';
import { alert } from '../ui.ts';
import { card, pad } from './parts.ts';
import { actsOf, clickedNote, pendingOf } from './pending.ts';

/** The number in the address is the card's number without the prefix. */
export const draftPath = (cardId: string) => `systems/draft/${cardId.slice(cardId.indexOf(':') + 1)}`;

export function draftPage(w: Web, id: string): Screen | undefined {
  const item = pendingOf(w, []).find((x) => x.kind === 'draft' && draftPath(x.card.id) === `systems/draft/${id}`);
  if (!item) return undefined;
  const [lead = '', ...said] = item.card.lines;
  const good = (l: string) => l === tr`All attack cases are blocked`;
  return {
    title: item.card.title,
    at: 'connections',
    up: ['connections', tr`External tools`],
    lead,
    body: html`${said.map((l) => alert(good(l) ? 'ok' : 'warn', l))}
${item.card.panels.map((p) => card(p.title, pad(html`<ul class="plain">${p.lines.map((l) => html`<li class="pre">${l}</li>`)}</ul>`)))}
${card(tr`Decision`, pad(clickedNote(w, item), actsOf(item)))}`,
  };
}
