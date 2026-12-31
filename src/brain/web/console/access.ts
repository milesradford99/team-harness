// Business systems reached through the gateway (other than code platforms): adding one with a form, looking at its
// content, access and credential, and verifying the connection (D-79).
import { checkSystem, Issuers, probe, type System, TEMPLATES } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { describe, keyNames, refuseBad, useSystem } from '../../access-config.ts';
import { UNUSED, usedBy } from '../../keys.ts';
import { cliUser } from '../../state.ts';
import { LEVELS } from '../../tool-admin.ts';
import type { Act, Reply, Screen, View, Web } from '../context.ts';
import { grantsOn, isGroup, resourcesOf } from '../data.ts';
import { html, table } from '../html.ts';
import { systemsOf } from '../repos.ts';
import { alert, careful, press, select } from '../ui.ts';
import { draftPage } from './access-draft.ts';
import { connectorPage, input } from './connector-form.ts';
import { changeKey, keysCard } from './keys.ts';
import { card, chip, empty, facts, Names, pad, tag } from './parts.ts';
import { platformPage } from './platform.ts';
import { STOP_NOTE } from './row-menu.ts';
import { openTo } from './scope.ts';

/** Feishu names its resources for the API, so say what they are. */
const WHAT: Record<string, string> = { docs: tr`Documents and wikis`, sheets: tr`Spreadsheets`, base: tr`Bases` };

/** The credential that is declared but not entered yet; undefined if none is missing. */
export const missingFor = (w: Web, s: System) => keyNames(s).find((k) => !w.state.secrets.get(k));

/** Groups that can read at least one resource, counting only access of their own. */
export function readersOf(w: Web, s: System): string[] {
  const edges = resourcesOf(w)
    .filter((r) => r.system === s.name)
    .flatMap((r) => grantsOn(w, r));
  const groups = edges.filter((e) => e.relation === 'reader' && e.subject.startsWith('group:'));
  return [...new Set(groups.map((e) => e.subject.slice('group:'.length)))].filter(isGroup);
}

const LEVEL: [string, string][] = [
  ['all', LEVELS.all],
  ['named', LEVELS.sensitive],
];

function addPage(id: string, keep: Record<string, string>): Screen | undefined {
  const t = Object.hasOwn(TEMPLATES, id) ? TEMPLATES[id] : undefined;
  if (!t) return undefined;
  return connectorPage(t, {
    act: 'system-add',
    id,
    fields: html`${t.fields.map((x) => input(x, x.name, keep))}${select('level', tr`Available to`, LEVEL, keep.level)}`,
  });
}

export const accessPage: View = (w, { rest = '', keep }): Screen | undefined => {
  if (rest.startsWith('add/')) return addPage(rest.slice('add/'.length), keep);
  if (rest.startsWith('draft/')) return draftPage(w, rest.slice('draft/'.length));
  const s = systemsOf(w).find((x) => x.name === rest);
  if (!s) return undefined;
  const lacks = missingFor(w, s);
  const swap = s.off
    ? press('system', tr`Enable`, { kind: 'quiet', with: { name: s.name, on: '1' } })
    : careful(tr`Disable`, STOP_NOTE, press('system', tr`Disable`, { kind: 'no mini', with: { name: s.name } }));
  const detail = describe(s, w.state.secrets)
    .split('\n')
    .slice(1, 3)
    .map((l): [string, string] => {
      const [, name = '', what = ''] = /^\s*([^：:]+)[：:]\s*(.*)$/.exec(l) ?? [];
      return [name, what];
    });
  const actions = html`${s.off ? chip('off', tr`Disabled`) : chip('ok', tr`Enabled`)}${press('system-check', tr`Verify connection`, { kind: 'quiet', busy: tr`Verifying`, with: { name: s.name } })}${swap}`;
  if (s.git) return platformPage(w, s, { actions, detail, lacks });
  const names = new Names(w);
  const plain = openTo(w);
  const lines = resourcesOf(w)
    .filter((r) => r.system === s.name)
    .map((r) => {
      const edges = grantsOn(w, r);
      const [readers, writers] = [
        edges.filter((e) => e.relation === 'reader'),
        edges.filter((e) => e.relation === 'writer' || e.relation === 'owner'),
      ];
      const some = (list: typeof edges, none: string) =>
        list.length
          ? html`${[...new Set(list.map((e) => e.subject))].map((x, i) => [i > 0 && tr`, `, names.thing(x)])}`
          : html`<span class="soft">${none}</span>`;
      return [
        html`<a href="repos/${encodeURIComponent(r.id)}">${r.name}</a>${s.issue?.kind === 'feishu-app' && html`<div class="soft small">${WHAT[r.name]}</div>`}`,
        r.sensitive ? tag(tr`Sensitive`, 'warn') : tag(tr`Business`),
        plain.anyone ? html`<span class="soft">${plain.writers}</span>` : some(writers, plain.writers),
        r.sensitive ? some(readers, tr`No groups named yet`) : html`<span class="soft">${plain.groups}</span>`,
      ];
    });
  return {
    title: s.name,
    at: 'connections',
    up: ['connections', tr`External tools`],
    ...(s.about ? { lead: s.about.split(/[：:]/)[0] as string } : {}),
    actions,
    body: html`${lacks !== undefined && alert('warn', tr`The credential ${lacks} is not set yet. Until then the system cannot be accessed.`, fromForm(s) ? html`<a class="btn quiet mini" href="systems/add/${s.name}">${tr`Set it`}</a>` : changeKey(w, lacks))}
${card(tr`Access`, table([tr`Content`, tr`Level`, tr`Members who can write`, tr`Groups that can read`], lines, empty(tr`No content is registered that could be accessed`)))}
${keysCard(w, keyNames(s))}
${card(tr`Configuration`, pad(facts([[tr`Hosts`, s.hosts.join(tr`, `)], ...detail, ...(s.about ? [[tr`Instructions`, s.about] as [string, string]] : [])])))}`,
  };
};

async function verify(w: Web, name: string): Promise<Reply> {
  const s = systemsOf(w).find((x) => x.name === name);
  if (!s) return { bad: tr`The system does not exist.` };
  const { good, problems } = await checkSystem(s, new Issuers(w.state.secrets.forGateway));
  return problems.length ? { bad: tr`${problems.join(tr`. `)}.` } : { good: tr`${good}.` };
}

/**
 * The list of endpoints is the same as the template's, so it was connected with the form and can be filled in again to
 * replace it; a form must not overwrite a configuration someone wrote.
 */
function fromForm(s: System): boolean {
  const t = Object.hasOwn(TEMPLATES, s.name) ? TEMPLATES[s.name] : undefined;
  if (!t) return false;
  const sample = t.make({ appId: 'x', url: 'https://x.example' }, false);
  return JSON.stringify(sample.routes) === JSON.stringify(s.routes);
}

export const accessActs: Record<string, Act> = {
  'system-check': async (w, f) => {
    const { good, bad } = await verify(w, f.get('name'));
    return good ? { good: tr`${f.get('name')}: ${good}` } : { bad: tr`${f.get('name')}: ${bad}` };
  },
  'system-add': async (w, f) => {
    const { db, secrets } = w.state;
    const id = f.get('use');
    const t = Object.hasOwn(TEMPLATES, id) ? TEMPLATES[id] : undefined;
    if (!t) return { bad: tr`There is no such system.` };
    const plain = t.fields.filter((x) => !x.secret).map((x) => x.name);
    const bad = (why: string) => ({ bad: why, keep: f.keep('level', ...plain) });
    const [secret, asks] = [f.get('secret'), t.fields.find((x) => x.secret)];
    const use = usedBy(t.key, db);
    const old = systemsOf(w).find((x) => x.name === id);
    if (old && !fromForm(old))
      return bad(
        tr`There already is a system called ${id} with a configuration of its own. Remove or rename it first.`,
      );
    if (!secret && !asks?.optional && !secrets.get(t.key)) return bad(tr`Enter ${asks?.label}.`);
    if (secret && secrets.get(t.key) && use !== UNUSED && use !== tr`used by ${id}`)
      return bad(tr`The credential ${t.key} is used by another system. Change that one first.`);
    try {
      const values = Object.fromEntries(plain.map((x) => [x, f.get(x)]));
      const c = t.make({ ...values, ...(secret ? { secret } : {}) }, f.get('level') === 'named');
      refuseBad(c);
      const leaks = probe(c);
      if (leaks.length) return bad(tr`The configuration did not pass the check: ${leaks.join(tr`. `)}.`);
      useSystem(db, c, cliUser());
    } catch (e) {
      return bad((e as Error).message);
    }
    if (secret) secrets.set({ name: t.key }, secret);
    const said = await verify(w, id);
    return { go: `systems/${id}`, ...(said.bad ? { bad: tr`Saved, but the verification failed: ${said.bad}` } : said) };
  },
};
