// Adds a built-in server-side tool: what was entered becomes a declaration, which is enabled once saved, and then it
// connects once. Whoever has this page open is an admin (INV-12).
import type { GroupKey } from '../../../contracts/index.ts';
import { tr } from '../../../lang/index.ts';
import { BUILTINS, type Builtin, type Level, MANIFEST, parseTool, type Tool, ToolStore } from '../../../tools/index.ts';
import { UNUSED, usedBy } from '../../keys.ts';
import { cliUser } from '../../state.ts';
import { LEVELS, refuseBadTool, ToolAdmin } from '../../tool-admin.ts';
import type { Act, Form, Reply, Screen, Visit, Web } from '../context.ts';
import { type Html, html } from '../html.ts';
import { icon } from '../icons.ts';
import { button, field, form, select } from '../ui.ts';
import { connectorPage, input } from './connector-form.ts';
import { allowAll, groupPick, pickedGroups } from './group-pick.ts';
import { card, pad, tag } from './parts.ts';
import { siteLoginStates } from './site-login.ts';
import { beginLogin } from './tool-login.ts';

type Where = Builtin['fields'][number]['where'];
const inputs = (b: Builtin) => b.fields.map((x) => ({ ...x, id: `${x.where}.${x.name}` }));

const parseList = (v: string | undefined) => (v ?? '').split(/[\s,，]+/).filter(Boolean);

const SITE_BADGES: Record<'ok' | 'warn' | 'wait', [string, string]> = {
  ok: [tr`Signed in`, 'good'],
  warn: [tr`Needs a look`, 'warn'],
  wait: [tr`Waiting for a sign-in`, ''],
};

function siteBadge(needLogin: boolean, on: boolean, st?: 'ok' | 'warn' | 'wait'): Html | '' {
  if (!needLogin) return '';
  if (!on) return tag(tr`Sign-in required`);
  const [label, tone] = SITE_BADGES[st ?? 'wait'];
  return tag(label, tone);
}

function sitePicker(
  b: Builtin,
  selected: Set<string>,
  o: { tool?: string; ready?: boolean; states?: Map<string, 'ok' | 'warn' | 'wait'>; edit?: boolean } = {},
): Html {
  const entries = Object.entries(b.sites ?? {});
  const plain = entries.filter(([, s]) => !s.browser?.length);
  const login = entries.filter(([, s]) => !!s.browser?.length);
  const item = ([id, s]: [string, NonNullable<Builtin['sites']>[string]]) => {
    const on = selected.has(id);
    const needLogin = !!s.browser?.length;
    const st = on && needLogin ? o.states?.get(id) : undefined;
    const go =
      o.tool && on && needLogin && o.ready
        ? html`<a class="btn quiet mini" href="tools/login/${o.tool}/${id}/0">${st === 'ok' ? tr`Manage the login` : tr`Go and sign in`}</a>`
        : '';
    return html`<div class="site-item${on ? ' on' : ''}"><label class="tick"><input type="checkbox" name="resources" value="${id}"${on && html` checked`}><span class="site-meta"><b>${s.label}</b><code>${id}</code></span></label><span class="site-act">${siteBadge(needLogin, on, st)}${go}</span></div>`;
  };
  const loginHint = o.edit
    ? tr`After saving the selection, install the browser and sign in under "Website logins" above; all groups with access can use the new sites.`
    : tr`After saving the selection, install the browser component and sign in on the page of the tool.`;
  return html`<fieldset class="site-picker"><legend>${b.resources?.label ?? tr`Open sites`}</legend>
${plain.length > 0 && html`<div class="site-group"><div class="soft small">${tr`Sites without a sign-in`}</div><div class="site-grid">${plain.map(item)}</div></div>`}
${login.length > 0 && html`<div class="site-group"><div class="soft small">${tr`Sites with a sign-in (browser)`}</div><div class="site-grid">${login.map(item)}</div><div class="soft small">${loginHint}</div></div>`}
</fieldset>`;
}

const WAYS = [
  ['login', tr`Sign-in`],
  ['token', tr`Paste a token`],
] as const;
const ways = (about: NonNullable<Builtin['login']>['about'], kind: string, now: string) =>
  html`<nav class="pick" aria-label="${tr`How to connect`}">${WAYS.map(
    ([id, name]) =>
      html`<a href="tools/add/${kind}?by=${id}"${id === now && html` aria-current="true"`}>${name}<small>${about[id]}</small></a>`,
  )}</nav>`;

/**
 * Pasting a text instead of filling in each field; the fields are folded and opened if something entered did not pass.
 */
function pasteOr(b: Builtin, each: Html, open: boolean): Html {
  if (!b.paste) return each;
  const { label, example } = b.paste;
  return html`${field('paste', label, { secret: true, placeholder: example, hint: tr`It is taken apart into address, database name, user name and password. The password is saved as a credential; it is never shown or handed to agents.` })}
<details${open && html` open`}><summary>${icon('right')}${tr`Fill in the fields one by one`}</summary><div>${each}</div></details>`;
}

export function addPage(w: Web, kind: string, { q, keep }: Visit): Screen | undefined {
  const b = Object.hasOwn(BUILTINS, kind) ? BUILTINS[kind] : undefined;
  if (!b) return undefined;
  const login = !!b.login && q.get('by') !== 'token';
  const fields = inputs(b).filter((x) => !login || x.where !== 'keys');
  const each = html`${fields.map((x) => input(x, x.id, keep, !!b.paste))}`;
  return connectorPage(b, {
    act: login ? 'tool-add-login' : 'tool-add',
    id: kind,
    login,
    ...(b.login ? { ways: ways(b.login.about, kind, login ? 'login' : 'token') } : {}),
    fields: html`${field('name', tr`Name`, { value: keep.name ?? b.start?.name, placeholder: 'orders-db', required: !b.paste, hint: tr`Lowercase letters, digits and hyphens; agents use this name to call it${b.paste ? tr`. If empty, the name of the database is used` : ''}` })}
${field('description', tr`Description`, { value: keep.description ?? b.start?.description, placeholder: tr`Orders database: orders, payments and refunds`, required: true, hint: tr`Say what is in it; agents decide by this when to use it` })}
${pasteOr(
  b,
  each,
  fields.some((x) => !x.options && keep[x.id]),
)}
${b.resources && (b.sites ? sitePicker(b, new Set(parseList(keep.resources ?? b.start?.resources))) : field('resources', b.resources.label, { value: keep.resources ?? b.start?.resources, placeholder: b.resources.example, required: true, hint: tr`Separate several with spaces; access can be granted for each product` }))}
${select('level', tr`Available to`, Object.entries(LEVELS), keep.level ?? 'named')}${groupPick(w, keep)}`,
  });
}

const resourcesIn = (f: Form) => [...new Set(f.all('resources').flatMap((v) => parseList(v)))];

const valueIn = (f: Form, b: Builtin) => inputs(b).flatMap((x) => (x.where === 'keys' ? [f.get(x.id)] : []))[0];

function manifestOf(f: Form, b: Builtin, name: string, login: boolean) {
  const of = (where: Where) =>
    Object.fromEntries(
      inputs(b)
        .filter((x) => x.where === where)
        .map((x) => [x.name, where === 'keys' ? name : f.get(x.id)])
        .filter(([, v]) => v),
    );
  const resources = resourcesIn(f);
  const own = {
    ...{ connect: of('connect'), env: of('env') },
    ...(login ? { login: {} } : { keys: of('keys') }),
    ...(resources.length ? { resources } : {}),
  };
  return { description: f.get('description'), use: f.get('use'), ...own };
}

/** Takes what was pasted apart into the fields; without a name, uses that of the database. */
function unpack(f: Form, b: Builtin): Form {
  const { paste } = b;
  if (!paste) return f;
  const got = f.get('paste') ? paste.read(f.get('paste')) : {};
  const all = inputs(b);
  const full = f.with(Object.fromEntries(all.flatMap((x) => (got[x.name] ? [[x.id, got[x.name] as string]] : []))));
  if (full.get('name')) return full;
  const from = full.get(all.find((x) => x.name === paste.name)?.id ?? '');
  return full.with({
    name: from
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, ''),
  });
}

/** What is wrong with the input; the declaration's own checks are in parseTool. */
function problem(w: Web, f: Form, b: Builtin, login: boolean): string | undefined {
  const { db, secrets } = w.state;
  const name = f.get('name');
  const lacks = inputs(b).find((x) => !x.optional && x.where !== 'keys' && !f.get(x.id));
  if (lacks) return tr`${b.paste ? tr`paste ${b.paste.label} or ` : ''}enter ${lacks.label}`;
  if (!name) return tr`Enter a name`;
  if (new ToolStore(db).get(name)) return tr`There already is a tool called ${name}`;
  if (!Object.hasOwn(LEVELS, f.get('level'))) return tr`The scope is not valid`;
  const { sites } = b;
  const resources = resourcesIn(f);
  if (sites && !resources.length) return tr`Choose at least one site`;
  const unknown = sites && resources.find((r) => !Object.hasOwn(sites, r));
  if (unknown) return tr`There is no site ${unknown}`;
  if (login || !b.needs.keys.length) return undefined;
  const [had, value] = [!!secrets.get(name), valueIn(f, b)];
  if (had && value && usedBy(name, db) !== UNUSED)
    return tr`The credential ${name} is used by another system. Use another name for the tool`;
  return had || value ? undefined : tr`Enter the credential`;
}

interface Read {
  b: Builtin;
  /** What was pasted has been taken apart. */
  f: Form;
  t: Tool;
  level: Level;
  groups: GroupKey[];
}

/** Turns the input into a declaration and checks whether it works; if not, says why and keeps what was entered. */
function read(w: Web, raw: Form, login: boolean): Read | Reply {
  const use = raw.get('use');
  const b = Object.hasOwn(BUILTINS, use) ? BUILTINS[use] : undefined;
  if (!b) return { bad: tr`There is no such built-in tool.` };
  let f = raw;
  try {
    f = unpack(raw, b);
  } catch (e) {
    return again(raw, b, (e as Error).message);
  }
  const wrong = problem(w, f, b, login);
  if (wrong) return again(f, b, wrong);
  try {
    const content = `${JSON.stringify(manifestOf(f, b, f.get('name'), login), null, 2)}\n`;
    const t = parseTool(f.get('name'), [{ path: MANIFEST, content }]);
    return { b, f, t, level: f.get('level') as Level, groups: pickedGroups(w, f) };
  } catch (e) {
    return again(f, b, (e as Error).message);
  }
}

function again(f: Form, b: Builtin, why: string): Reply {
  const plain = inputs(b).flatMap((x) => (x.where === 'keys' ? [] : [x.id]));
  const lost =
    b.paste && f.get('paste') ? tr`${b.paste.label} contains a password and was not kept. Paste it again.` : '';
  const many = { resources: resourcesIn(f).join(' '), groups: f.all('group').join(' ') };
  return {
    bad: tr`${why}. ${lost}`,
    keep: { ...f.keep('name', 'description', 'level', ...plain), ...many },
  };
}

/**
 * With signing in, it is not enabled yet: it is saved only after signing in and confirming the account (tool-login.ts).
 */
export const toolAddLogin: Act = async (w, f, origin) => {
  const got = read(w, f, true);
  if (!('t' in got)) return got;
  try {
    refuseBadTool(w.state.db, got.t);
    return await beginLogin(w, got.t, origin, { level: got.level, groups: got.groups });
  } catch (e) {
    return again(f, got.b, tr`Cannot start the sign-in: ${(e as Error).message}`);
  }
};

/** Changes the open sites without removing the tool; everything else stays the same. */
export function sitesCard(w: Web, t: Tool): Html | false {
  const b = BUILTINS[t.use ?? ''];
  if (!b?.sites || !b.resources) return false;
  const { ready, states } = siteLoginStates(w, t);
  return card(
    b.resources.label,
    pad(
      form(
        'tool-sites',
        tr`Saving`,
        html`<input type="hidden" name="name" value="${t.name}">${sitePicker(b, new Set(t.resources), { tool: t.name, ready, states, edit: true })}<div class="end">${button(tr`Save`, 'quiet')}</div>`,
      ),
    ),
  );
}

export const saveSites: Act = (w, f) => {
  const t = new ToolStore(w.state.db).get(f.get('name'))?.tool;
  const sites = BUILTINS[t?.use ?? '']?.sites;
  if (!t || !sites) return { bad: tr`The tool does not exist.` };
  const resources = resourcesIn(f);
  if (!resources.length) return { bad: tr`Choose at least one site.` };
  const unknown = resources.find((r) => !Object.hasOwn(sites, r));
  if (unknown) return { bad: tr`There is no site ${unknown}.` };
  const files = t.files.map((x) =>
    x.path === MANIFEST
      ? { ...x, content: `${JSON.stringify({ ...JSON.parse(x.content), resources }, null, 2)}\n` }
      : x,
  );
  new ToolAdmin(w.state.db, cliUser()).enable(parseTool(t.name, files));
  return { good: tr`The open sites were changed, effective immediately; the admins were notified.` };
};

/** verify: connects once right after saving, the same as "Verify connection" on the page. */
export const toolAdd =
  (verify: (w: Web, name: string) => Promise<Reply>): Act =>
  async (w, raw) => {
    const got = read(w, raw, false);
    if (!('t' in got)) return got;
    const { b, f, t, level, groups } = got;
    const { db, secrets } = w.state;
    const { name } = t;
    const value = valueIn(f, b);
    try {
      const admin = new ToolAdmin(db, cliUser());
      admin.enable(t, level);
      allowAll(admin, name, groups);
      if (value) secrets.set({ name }, value);
    } catch (e) {
      return again(f, b, (e as Error).message);
    }
    const said = await verify(w, name);
    const saved = tr`Enabled the tool ${name}; the admins were notified`;
    return {
      go: `tools/${name}`,
      ...(said.bad ? { bad: tr`${saved}. ${said.bad}` } : { good: tr`${saved}. ${said.good}` }),
    };
  };
