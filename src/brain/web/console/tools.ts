// A server-side tool: its content, who can use it and who called it; and one waiting to be confirmed (D-79). The list
// is in connections.ts.
import { createToolRunner } from '../../../executor/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { describeTool, type Enabled, type Level, Runs, resourcesOf, ToolStore } from '../../../tools/index.ts';
import { cliUser } from '../../state.ts';
import { LEVELS, missingKeys, ToolAdmin, toolWarnings, writeNote } from '../../tool-admin.ts';
import { type Draft, ToolDrafts } from '../../tool-drafts.ts';
import { loginProblem, NOT_REVOKED, ToolLogins } from '../../tool-logins.ts';
import { type Act, type Reply, type Screen, settingsOf, type View, type Web } from '../context.ts';
import { historyOf } from '../data.ts';
import { type Html, html, table, trHtml, when } from '../html.ts';
import { alert, button, careful, field, form, more, press, select } from '../ui.ts';
import { openGroups } from './group-pick.ts';
import { keysCard } from './keys.ts';
import { card, chip, empty, facts, Names, pad } from './parts.ts';
import { edgeTable, grantForm } from './people.ts';
import { DROP_NOTE, STOP_NOTE } from './row-menu.ts';
import { loginCard, loginPage } from './site-login.ts';
import { addPage, saveSites, sitesCard, toolAdd, toolAddLogin } from './tool-add.ts';
import { signInCard } from './tool-login.ts';
import { callTable } from './turns.ts';

const storeOf = (w: Web) => new ToolStore(w.state.db);
const adminOf = (w: Web) => new ToolAdmin(w.state.db, cliUser());
const draftsOf = (w: Web) => new ToolDrafts(w.state.db, w.state.secrets);
const loginsOf = (w: Web) => new ToolLogins(w.state.db, w.state.secrets.logins);
const levels = Object.entries(LEVELS);
const state = (e: Enabled) => (e.off ? chip('off', tr`Disabled`) : chip('ok', tr`Enabled`));

const files = (list: Enabled['tool']['files']) =>
  list.map((f) =>
    more(
      tr`${f.path} (${f.content.split('\n').length} ${plural(f.content.split('\n').length, 'line')})`,
      html`<pre>${f.content}</pre>`,
    ),
  );

/** One waiting to be confirmed, with its full text; the buttons are the same as on the Feishu card. */
function draftPage(w: Web, d: Draft): Screen {
  const t = draftsOf(w).read(d);
  const changes = draftsOf(w).changes(d);
  const act = (value: string, label: string, kind = '') =>
    press('tool-decide', label, { kind, with: { id: d.id, value } });
  const buttons = d.base
    ? act('update', tr`Approve the update`)
    : html`${act('all', tr`Enable (all groups)`)} ${act('named', tr`Enable (only the groups named)`, 'quiet')}`;
  return {
    title: d.name,
    at: 'connections',
    up: ['connections', tr`External tools`],
    lead: d.base
      ? tr`The content in the Harness repository has changed. The current version stays in use until this is confirmed.`
      : tr`From the Harness repository, not enabled yet.`,
    actions: html`${act('reject', tr`Reject`, 'quiet')} ${buttons}`,
    body: html`${[...writeNote(t), ...toolWarnings(w.state.db, w.state.secrets, t)].map((x) => alert('warn', x))}
${changes.length > 0 && card(tr`Changes`, pad(html`<ul class="plain">${changes.map((l) => html`<li>${l}</li>`)}</ul>`))}
${keysCard(w, [...new Set(Object.values(t.keys))])}
${card(tr`Declaration`, pad(facts(about(describeTool(t)))))}${card(tr`Files`, pad(files(d.files)))}`,
  };
}

/** Splits each line `name: content` into two columns. */
const about = (lines: string[]): [string, string][] =>
  lines.map((l) => {
    const [, k = '', v = ''] = /^(.*?)(?:：|: | (?=单次|\d))([\s\S]*)$/.exec(l) ?? [];
    return k ? [k, v] : [tr`Run time`, l];
  });

const keyCard = (tool: string, key: string) =>
  card(
    tr`Set the credential ${key}`,
    pad(
      form(
        'tool-key',
        tr`Saving`,
        html`<div class="line"><input type="hidden" name="tool" value="${tool}"><input type="hidden" name="key" value="${key}">${field('value', tr`Credential`, { secret: true, required: true })}${button(tr`Save`)}</div>`,
      ),
    ),
  );

function groupsCard(w: Web, e: Enabled, names: Names): Html {
  const { name } = e.tool;
  const now = adminOf(w).groups(name);
  const rest = openGroups(w).filter((g) => !now.includes(g));
  const level = form(
    'tool-level',
    tr`Saving`,
    html`<div class="line"><input type="hidden" name="name" value="${name}">${select('level', tr`Available to`, levels, e.level)}${button(tr`Save`, 'quiet')}</div>`,
  );
  const lines = now.map((g) => [
    names.link(g),
    press('tool-group', tr`Remove`, { kind: 'no mini', with: { name, group: g } }),
  ]);
  return card(
    tr`Groups that can use it`,
    html`${pad(level)}${
      e.level !== 'all' &&
      html`${table([tr`Group`, ''], lines, empty(tr`No groups named yet`, tr`Once named, these groups can use the tool.`))}${
        rest.length > 0 &&
        pad(
          form(
            'tool-group',
            tr`Adding`,
            html`<div class="line"><input type="hidden" name="name" value="${name}"><input type="hidden" name="on" value="1">${select(
              'group',
              tr`Add a group`,
              rest.map((g) => [g, names.of(g)]),
            )}${button(tr`Add`, 'quiet')}</div>`,
          ),
        )
      }`
    }`,
  );
}

export const toolPage: View = (w, v): Screen | undefined => {
  const { rest = '' } = v;
  const [kind, id = ''] = rest.split('/');
  if (kind === 'add') return addPage(w, id, v);
  if (kind === 'login') return loginPage(w, rest.split('/').slice(1));
  if (kind === 'draft') {
    const d = draftsOf(w)
      .waiting()
      .find((x) => x.id === id);
    return d && draftPage(w, d);
  }
  const e = storeOf(w).get(rest);
  if (!e) return undefined;
  const { tool: t } = e;
  const names = new Names(w);
  const resources = resourcesOf(t.name, t).map((r) => `tools/${r}`);
  const writers = historyOf(w)
    .current()
    .filter((x) => (x.relation === 'writer' || x.relation === 'owner') && resources.includes(x.object.slice(4)));
  const writes = Object.values(t.actions).some((a) => a.access === 'write');
  const swap = e.off
    ? press('tool-turn', tr`Resume`, { kind: 'quiet', with: { name: t.name } })
    : careful(
        tr`Disable`,
        STOP_NOTE,
        press('tool-turn', tr`Disable`, { kind: 'no mini', with: { name: t.name, off: '1' } }),
      );
  const drop = careful(
    tr`Remove`,
    DROP_NOTE,
    press('tool-drop', tr`Remove`, { kind: 'no mini', with: { name: t.name } }),
  );
  return {
    title: t.name,
    at: 'connections',
    up: ['connections', tr`External tools`],
    lead: t.description,
    actions: html`${state(e)}${(t.mcp || t.check) && press('tool-check', tr`Verify connection`, { kind: 'quiet', busy: tr`Verifying`, with: { name: t.name } })}${swap}${drop}`,
    body: html`${toolWarnings(w.state.db, w.state.secrets, t).map((x) => alert('warn', x))}
${missingKeys(w.state.secrets, t).map((k) => keyCard(t.name, k))}
${signInCard(w, t)}${loginCard(w, t)}${keysCard(w, [...new Set(Object.values(t.keys))])}
${card(tr`Declaration`, pad(facts(about(describeTool(t).slice(1))), files(t.files)), html`<span class="soft small">${trHtml`Enabled by ${names.link(e.by)} at ${when(e.at)}`}</span>`)}
${sitesCard(w, t)}${groupsCard(w, e, names)}
${writes && card(tr`Write access`, html`${edgeTable(names, writers, 'subject')}${pad(html`<p class="soft small" style="margin-bottom:14px">${tr`Admins can always write. Other members need an approval to write, which is valid once for exactly those arguments.`}</p>`, e.off ? undefined : grantForm(w, { what: resources.length > 1 ? resources : (resources[0] as string) }))}`)}
${card(tr`Recent calls`, callTable(storeOf(w).calls({ tool: t.name, limit: 50 }), names, true))}`,
  };
};

const said = (text: string): Reply => ({ good: tr`${text}, effective immediately; the admins were notified.` });

/** Really connects once with the present credential; the first time it also downloads the official command line. */
async function verify(w: Web, name: string): Promise<Reply> {
  const e = storeOf(w).get(name);
  if (!e) return { bad: tr`The tool does not exist.` };
  const lacks = missingKeys(w.state.secrets, e.tool);
  if (lacks.length) return { bad: tr`The credential ${lacks.join(tr`, `)} is not set yet.` };
  const login = loginProblem(w.state.secrets.logins, e.tool);
  if (login) return { bad: tr`${login}.` };
  const runner = createToolRunner(w.state.dataDir, 'cli', () => settingsOf(w)?.line?.proxy ?? '');
  try {
    const r = await new Runs(runner, w.state.secrets.forGateway, loginsOf(w)).verify(e.tool);
    if (r.login)
      return {
        bad: tr`${r.login} is not signed in or needs a verification. Handle it under "Website logins" on the page of the tool.`,
      };
    const text = r.text.trim().slice(0, 300);
    return r.ok
      ? {
          good:
            Object.keys(e.tool.keys).length || e.tool.login ? tr`Connected; the credential is valid.` : tr`Connected.`,
        }
      : { bad: tr`The verification failed: ${text}` };
  } catch (x) {
    return { bad: tr`The verification failed: ${(x as Error).message}` };
  }
}

export const toolActs: Record<string, Act> = {
  'tool-turn': (w, f) => {
    const off = f.get('off') === '1';
    if (!adminOf(w).turn(f.get('name'), off)) return { bad: tr`The tool does not exist.` };
    return said(`${off ? tr`Disabled` : tr`Enabled again`} ${f.get('name')}`);
  },
  'tool-check': async (w, f) => {
    const { good, bad } = await verify(w, f.get('name'));
    return good ? { good: tr`${f.get('name')}: ${good}` } : { bad: tr`${f.get('name')}: ${bad}` };
  },
  'tool-add': toolAdd(verify),
  'tool-sites': saveSites,
  'tool-add-login': toolAddLogin,
  'tool-drop': async (w, f) => {
    const name = f.get('name');
    if (!adminOf(w).remove(name)) return { bad: tr`The tool does not exist.` };
    const ended = await loginsOf(w).forget(name);
    return {
      go: 'connections',
      ...said(tr`The tool ${name} was removed`),
      ...(ended ? {} : { bad: tr`Removed. ${NOT_REVOKED}` }),
    };
  },
  /** Only accepts credentials this tool declares and does not have yet; existing ones are replaced with key-set. */
  'tool-key': (w, f) => {
    const [e, key] = [storeOf(w).get(f.get('tool')), f.get('key')];
    if (!e || !missingKeys(w.state.secrets, e.tool).includes(key))
      return { bad: tr`The credential is already set, or the tool does not exist.` };
    w.state.secrets.set({ name: key }, f.get('value'));
    return { good: tr`The credential ${key} was saved, effective immediately.` };
  },
  'tool-level': (w, f) => {
    if (!Object.hasOwn(LEVELS, f.get('level'))) return { bad: tr`The scope is not valid.` };
    adminOf(w).setLevel(f.get('name'), f.get('level') as Level);
    return said(tr`The scope was changed`);
  },
  'tool-group': (w, f) => {
    adminOf(w).allow(f.get('name'), f.get('group'), f.get('on') === '1');
    return said(f.get('on') === '1' ? tr`The group was added` : tr`The group was removed`);
  },
  'tool-decide': (w, f) => {
    const drafts = draftsOf(w);
    const d = drafts.waiting().find((x) => x.id === f.get('id'));
    const who = cliUser();
    const r = drafts.decide(f.get('id'), f.get('value'), who, tr`${who.slice('cli:'.length)} (this machine)`);
    if (!r.ok) return { bad: tr`${r.text}.` };
    return { go: f.get('value') === 'reject' ? 'connections' : `tools/${d?.name}`, good: tr`${r.text}.` };
  },
};
