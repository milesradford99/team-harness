// One code platform: its token, repositories and switch are all here (D-79). Connecting it and changing its
// repositories goes through guide/code.
import type { System } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { keyNames } from '../../access-config.ts';
import { usesOwnLogin } from '../../own-repos.ts';
import type { Screen, Web } from '../context.ts';
import { resourcesOf } from '../data.ts';
import { html, table, trHtml } from '../html.ts';
import { PLATFORM_NAMES, platformOf } from '../repos.ts';
import { alert } from '../ui.ts';
import { keysCard } from './keys.ts';
import { card, empty, facts, pad } from './parts.ts';
import { levelTag } from './projects.ts';

const SHOWN = 10;

/**
 * parts: the switch, the description of the configuration and the missing credential, provided by access.ts as for
 * other systems.
 */
export function platformPage(
  w: Web,
  s: System,
  parts: { actions: Screen['actions']; detail: [string, string][]; lacks: string | undefined },
): Screen {
  const kind = platformOf(s.name);
  const edit = `guide/code${kind ? `?on=${kind}` : ''}`;
  const all = resourcesOf(w).filter((r) => r.system === s.name);
  const lines = all
    .slice(0, SHOWN)
    .map((r) => [html`<a href="repos/${encodeURIComponent(r.id)}">${r.name}</a>`, levelTag(r.sensitive)]);
  const own = usesOwnLogin(s);
  return {
    title: kind ? PLATFORM_NAMES[kind] : s.name,
    at: 'connections',
    up: ['connections', tr`External tools`],
    ...(parts.actions ? { actions: parts.actions } : {}),
    body: html`${parts.lacks !== undefined && alert('warn', tr`The credential ${parts.lacks} is not set yet. Until then the system cannot be accessed.`, html`<a class="btn quiet mini" href="${edit}">${tr`Set it`}</a>`)}
${card(
  tr`Repositories`,
  table([tr`Repository`, tr`Level`], lines, empty(tr`No repositories chosen yet`)),
  html`${all.length > SHOWN && html`<a href="repos?system=${s.name}">${trHtml`View all ${all.length}`}</a> `}<a class="btn quiet mini" href="${edit}">${tr`Add or remove repositories`}</a>`,
)}
${own ? card(tr`Credential`, pad(html`<p class="soft">${tr`Uses this machine's git login; no credential is kept.`}</p>`)) : keysCard(w, keyNames(s))}
${card(tr`Configuration`, pad(facts([[tr`Hosts`, s.hosts.join(tr`, `)], ...parts.detail])))}`,
  };
}
