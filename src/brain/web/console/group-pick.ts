// Choosing which groups can use a tool in the form for adding one; adding a group on the tool's page takes its
// candidates from here too.
import type { GroupKey } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import type { ToolAdmin } from '../../tool-admin.ts';
import type { Form, Web } from '../context.ts';
import { historyOf, isGroup } from '../data.ts';
import { type Html, html } from '../html.ts';
import { Names } from './parts.ts';

/** Enabled groups. */
export const openGroups = (w: Web): GroupKey[] =>
  historyOf(w)
    .current()
    .filter((x) => x.relation === 'reader' && x.object === 'set:business')
    .map((x) => x.subject.slice('group:'.length))
    .filter(isGroup);

/** Hidden by the style if "all enabled groups" is chosen. Not shown if no group is enabled. */
export function groupPick(w: Web, keep: Record<string, string>): Html | false {
  const names = new Names(w);
  const [all, on] = [openGroups(w), (keep.groups ?? '').split(' ')];
  return (
    all.length > 0 &&
    html`<fieldset class="groups"><legend>${tr`Groups that can use it`}</legend><p class="soft small">${tr`You can leave this empty and add them later on the page of the tool.`}</p>
${all.length > 8 && html`<input type="search" data-filter=".groups li" placeholder="${tr`Search groups`}" aria-label="${tr`Search groups`}">`}
<ul class="list short">${all.map((g) => html`<li><label class="tick"><input type="checkbox" name="group" value="${g}"${on.includes(g) && html` checked`}><span>${names.of(g)}</span></label></li>`)}</ul></fieldset>`
  );
}

/** Which ones were chosen in the form; not needed for a tool all groups can use. */
export function pickedGroups(w: Web, f: Form): GroupKey[] {
  if (f.get('level') === 'all') return [];
  const all = openGroups(w);
  return f.all('group').filter((g) => all.includes(g));
}

export const allowAll = (admin: ToolAdmin, name: string, groups: GroupKey[]) => {
  for (const g of groups) admin.allow(name, g);
};
