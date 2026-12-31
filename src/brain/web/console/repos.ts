// Repositories: the connected ones, their levels, the members who can write and the groups that can read. The token and
// switch of a platform are in platform.ts.
import { LOCAL } from '../../../config/index.ts';
import { createSystems } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import type { Edge } from '../../../policy/index.ts';
import { cliUser } from '../../state.ts';
import { type Act, grantsOf, type Screen, type View, type Web } from '../context.ts';
import { grantsOn, historyOf, isGroup, resourcesOf } from '../data.ts';
import { type Html, html, table, trHtml } from '../html.ts';
import { button, careful, form, select } from '../ui.ts';
import { block, card, empty, filters, Names, pad, pickOne, search, tag } from './parts.ts';
import { edgeTable, grantForm } from './people.ts';
import { levelTag, projectCard, projectsCard } from './projects.ts';
import { levelMenu, levelSwap } from './row-menu.ts';
import { openTo } from './scope.ts';

const isWho = (e: Edge) => e.relation === 'writer' || e.relation === 'owner';

function few(names: Names, edges: Edge[]): Html {
  const seen = [...new Set(edges.map((e) => e.subject))];
  return html`${seen.slice(0, 3).map((s, i) => [i > 0 && tr`, `, names.thing(s)])}${seen.length > 3 && tr` and more, ${seen.length} in total`}`;
}

export const reposPage: View = async (w, { q }): Promise<Screen> => {
  const names = new Names(w);
  const systems = createSystems(w.state.db)
    .list()
    .filter((s) => s.git);
  const [text, system, kind] = ['text', 'system', 'kind'].map((k) => q.get(k)?.trim().toLowerCase() ?? '') as [
    string,
    string,
    string,
  ];
  const list = resourcesOf(w).filter(
    (r) =>
      systems.some((s) => s.name === r.system) &&
      r.id.includes(text) &&
      (!system || r.system === system) &&
      (!kind || r.sensitive === (kind === 'sensitive')),
  );
  const plain = openTo(w);
  const off = new Set(systems.filter((s) => s.off).map((s) => s.name));
  const lines = list.map((r) => {
    const edges = grantsOn(w, r);
    const [writers, readers] = [edges.filter(isWho), edges.filter((e) => e.relation === 'reader')];
    return [
      html`<a href="repos/${encodeURIComponent(r.id)}">${r.name}</a>${off.has(r.system) && html` ${tag(tr`Platform disabled`, 'warn')}`}`,
      html`<a href="systems/${r.system}">${r.system}</a>`,
      levelMenu(r, plain.groups),
      writers.length && !plain.anyone ? few(names, writers) : html`<span class="soft">${plain.writers}</span>`,
      r.sensitive
        ? readers.length
          ? few(names, readers)
          : html`<span class="soft">${tr`None`}</span>`
        : html`<span class="soft">${plain.groups}</span>`,
    ];
  });
  return {
    title: tr`Repositories`,
    lead: tr`The repositories agents can access. Sensitive ones can only be read by the groups named.`,
    at: 'repos',
    actions: html`<a class="btn" href="guide/code">${tr`Connect repositories`}</a>`,
    body: html`${filters(
      'repos',
      search('text', text, tr`Search repositories`),
      pickOne(
        'system',
        tr`All platforms`,
        systems.map((s) => [s.name, s.name]),
        system,
      ),
      pickOne(
        'kind',
        tr`All levels`,
        [
          ['business', tr`Business`],
          ['sensitive', tr`Sensitive`],
        ],
        kind,
      ),
    )}${block(table([tr`Repository`, tr`Platform`, tr`Level`, tr`Members who can write`, tr`Groups that can read`], lines, systems.length ? empty(tr`No repositories match`) : empty(tr`No repositories connected yet`, tr`Agents can use them as soon as they are connected.`)))}
${await projectsCard(w)}`,
  };
};

export const repoPage: View = async (w, { rest = '' }): Promise<Screen | undefined> => {
  const r = resourcesOf(w).find((x) => x.id === rest);
  if (!r) return undefined;
  const names = new Names(w);
  const local = r.system === LOCAL;
  const git = local || createSystems(w.state.db).get(r.system)?.git !== undefined;
  const plain = openTo(w);
  const noun = git ? tr`repository` : tr`content`;
  const edges = grantsOn(w, r);
  const mine = new Set(edges.filter((e) => e.object === `res:${r.id}`).map((e) => e.subject));
  const groups = historyOf(w)
    .known()
    .filter((k) => isGroup(k.key) && !mine.has(`group:${k.key}`));
  // The Harness repository kept on this machine has no level: everyone has to read it, and it is not a business
  // repository.
  const levelled = r.sensitive || r.business;
  const read = r.sensitive
    ? html`${edgeTable(
        names,
        edges.filter((e) => e.relation === 'reader'),
        'subject',
      )}${
        groups.length > 0 &&
        pad(
          form(
            'grant-read',
            tr`Granting`,
            html`<div class="line"><input type="hidden" name="what" value="${r.id}">${select(
              'group',
              tr`Grant read access to groups`,
              groups.map((g) => [g.key, g.name]),
            )}${button(tr`Grant access`, 'quiet')}</div>`,
          ),
        )
      }`
    : pad(html`<p class="soft">${trHtml`${levelled && tr`Business ${noun}. `}Readable by: ${plain.groups}.`}</p>`);
  const { label, note, action } = levelSwap(r, noun, plain.groups);
  return {
    title: r.name,
    at: git ? 'repos' : 'connections',
    up: git ? ['repos', tr`Repositories`] : [`systems/${r.system}`, r.system],
    actions: html`${tag(r.system)} ${levelled && levelTag(r.sensitive)}`,
    body: html`${local && (await projectCard(w, r.name))}${!plain.anyone && card(tr`Write access`, html`${edgeTable(names, edges.filter(isWho), 'subject')}${pad(html`<p class="soft small" style="margin-bottom:14px">${tr`Admins can always write. When other members write, the owner approves, or an admin if there is no owner.`}</p>`, grantForm(w, { what: r.id }))}`)}
${card(tr`Read access`, read, levelled && careful(label, note, action))}`,
  };
};

export const repoActs: Record<string, Act> = {
  system: (w, f) => {
    const on = f.get('on') === '1';
    createSystems(w.state.db).setOff(f.get('name'), !on, cliUser());
    return { good: on ? tr`Enabled, effective immediately.` : tr`Disabled, effective immediately.` };
  },
  level: (w: Web, f) => {
    const [id, sensitive] = [f.get('id'), f.get('sensitive') === '1'];
    const r = resourcesOf(w).find((x) => x.id === id);
    if (r && !r.sensitive && !r.business) return { bad: tr`The level of this repository cannot be changed.` };
    if (r?.system === LOCAL) {
      grantsOf(w).setLevel(r, sensitive ? 'sensitive' : 'business');
      return { good: tr`The level was changed, effective immediately.` };
    }
    const systems = createSystems(w.state.db);
    const s = r && systems.get(r.system);
    if (!r || !s) return { bad: tr`It does not exist.` };
    const { off: _, ...config } = s;
    const without = (list: string[] = []) => list.filter((x) => x.toLowerCase() !== r.name);
    const resources = [...without(s.resources), ...(sensitive ? [] : [r.name])];
    const secret = [...without(s.sensitive), ...(sensitive ? [r.name] : [])];
    systems.connect({ ...config, resources, sensitive: secret }, cliUser(), { keepOff: true });
    grantsOf(w).register(r.system, resources, secret);
    return { good: tr`The level was changed, effective immediately.` };
  },
};
