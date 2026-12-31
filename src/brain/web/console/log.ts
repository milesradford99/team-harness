// Approval records and access changes: requests for access and how they were handled, and every change of access
// control.

import { tr } from '../../../lang/index.ts';
import type { AccessChange } from '../../../policy/index.ts';
import type { Screen, View } from '../context.ts';
import { DAY, historyOf, keyOf, turnsOf } from '../data.ts';
import { day, type Html, html, stamp, table, trHtml } from '../html.ts';
import { rows } from '../ui.ts';
import { block, chip, empty, filters, Names, pageOf, pager, pickOne } from './parts.ts';
import { itemRow, pendingOf } from './pending.ts';
import { decision } from './turns.ts';

export const approvalsPage: View = (w, { q }): Screen => {
  const history = historyOf(w);
  const turns = turnsOf(w);
  const names = new Names(w, turns);
  const all = history.tickets();
  const waiting = history.waiting().reverse();
  const show = q.get('show') === 'all' || (!q.has('show') && !waiting.length) ? 'all' : 'waiting';
  const picked = show === 'all' ? all : waiting;
  const { list, at } = pageOf(picked, q);
  const lines = list.map((t) => [
    stamp(t.createdAt),
    names.person(keyOf(t.commander)),
    t.resource,
    html`<code>${t.request}</code>`,
    decision(names, t),
    html`<a class="keep" href="turns/${t.turnId}">${tr`View the task`}</a>`,
  ]);
  const items = pendingOf(w, turns).filter((x) => x.kind === 'ticket');
  const heads = [tr`Time`, tr`Requested by`, tr`Write access to`, tr`Triggered by the request`, tr`Result`, ''];
  const body =
    show === 'waiting' && items.length
      ? block(rows(items.reverse().map((x) => itemRow(w, names, x))))
      : block(
          table(
            heads,
            lines,
            empty(show === 'all' ? tr`No approval records yet` : tr`No requests are waiting for approval`),
          ),
          pager('approvals', q, at, picked.length),
        );
  return {
    title: tr`Approvals`,
    lead: tr`Handle requests for write access and look at earlier results. Requests are also sent to the approvers in a private chat and can be handled in either place.`,
    at: 'approvals',
    body: html`${filters('approvals', pickOne('show', tr`Waiting (${waiting.length})`, [['all', tr`All`]], show === 'all' ? 'all' : ''))}
${body}
<p class="foot">${trHtml`If you approve the same member often, grant long-term access under <a href="people">Members</a>.`}</p>`,
  };
};

const IN: Record<string, string> = {
  'set:all': tr` (sensitive)`,
  'set:business': tr` (business repository)`,
  'set:open': tr` (all enabled groups can use it)`,
  'set:named': tr` (only the groups named can use it)`,
};

function changed(names: Names, c: AccessChange): Html {
  const [s, o] = [names.thing(c.subject), names.thing(c.object)];
  const said: Record<AccessChange['relation'], Html> = {
    reader: trHtml`Read access of ${s} to ${o}`,
    writer: trHtml`Write access of ${s} to ${o}`,
    owner: c.object === 'set:all' ? trHtml`The admin role of ${s}` : trHtml`${s} as owner of ${o}`,
    member: c.object === 'set:direct' ? trHtml`Authorization of ${s} for direct mode` : trHtml`${s} joining ${o}`,
    uses: trHtml`${s} using ${o}`,
    in: html`${s}${IN[c.object] ?? ''}`,
    hosts: html``,
    commands: html``,
    lends: html``,
  };
  const lasts = c.expiresAt !== undefined && c.expiresAt < Date.now() + 9999 * DAY;
  return html`${said[c.relation]}${lasts && html`<span class="soft">${trHtml`, valid until ${day(c.expiresAt as number)}`}</span>`}`;
}

export const changesPage: View = (w, { q }): Screen => {
  const names = new Names(w, turnsOf(w));
  const all = historyOf(w).changes(5000);
  const { list, at } = pageOf(all, q);
  const lines = list.map((c) => [
    stamp(c.at),
    names.person(c.by),
    c.change === 'add' ? chip('ok', tr`Added`) : chip('off', tr`Removed`),
    changed(names, c),
    c.ticket ? trHtml`Approval request <code>${c.ticket}</code>` : c.by.startsWith('cli:') ? tr`On this machine` : '',
  ]);
  return {
    title: tr`Access changes`,
    lead: tr`All changes of roles, access and groups, with who made them, when and where.`,
    at: 'changes',
    body: html`${block(table([tr`Time`, tr`Changed by`, tr`Action`, tr`Content`, tr`Source`], lines, empty(tr`No access changes yet`)), pager('changes', q, at, all.length))}`,
  };
};
