// The connected systems by category (D-79): code platforms, those reached through the gateway, and server-side tools.
// They are connected in different ways, but to an admin all of them are "what agents can use", so they are in one table
// with the same columns.
import type { Category } from '../../../contracts/index.ts';
import { createEgressLog, type System, TEMPLATES } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { BUILTINS, type Enabled, ToolStore } from '../../../tools/index.ts';
import { cliUser } from '../../state.ts';
import { LEVELS, missingKeys, ToolAdmin } from '../../tool-admin.ts';
import { loginProblem } from '../../tool-logins.ts';
import type { Web } from '../context.ts';
import { DAY } from '../data.ts';
import { type Html, html, type Part, stamp, table } from '../html.ts';
import { PLATFORM_NAMES, platformOf, systemsOf } from '../repos.ts';
import { missingFor, readersOf } from './access.ts';
import { CATEGORIES, titleOf } from './catalog.ts';
import { card, chip, empty, Names } from './parts.ts';
import { dropMenu, statusMenu } from './row-menu.ts';

interface Row {
  category: Category;
  cells: Part[];
}

const used = (count = 0, failed = 0, what = tr`Failures`) =>
  html`${count}${failed > 0 && html`<div class="soft small">${what} ${failed}</div>`}`;
/** The vendor first, then the name agents use; those a team connected itself have no vendor, only a name. */
const title = (href: string, vendor: string | undefined, name: string, about: string) =>
  html`<a href="${href}"><b>${vendor ?? name}</b></a>${vendor && name && html` <code class="soft">${name}</code>`}<div class="soft small">${about}</div>`;
const state = (off: boolean | undefined, lacks: boolean) =>
  off ? chip('off', tr`Disabled`) : lacks ? chip('warn', tr`Credential missing`) : chip('ok', tr`Enabled`);
const soft = (text: string) => html`<span class="soft">${text}</span>`;

function rowsOf(w: Web): Row[] {
  const names = new Names(w);
  const seen = createEgressLog(w.state.db).used(30);
  const store = new ToolStore(w.state.db);
  const admin = new ToolAdmin(w.state.db, cliUser());
  const calls = store.calls({ limit: -1 }).filter((c) => Date.parse(c.at) > Date.now() - 30 * DAY);
  const few = (groups: string[]): Part =>
    groups.length
      ? html`${groups.slice(0, 3).map((g, i) => [i > 0 && tr`, `, names.link(g)])}${groups.length > 3 && tr` and more, ${groups.length} groups`}`
      : soft(tr`No groups named yet`);
  const system = (s: System): Row => {
    const u = seen.get(s.name);
    const kind = platformOf(s.name);
    const known = Object.hasOwn(TEMPLATES, s.name) ? TEMPLATES[s.name] : undefined;
    const vendor = kind ? PLATFORM_NAMES[kind] : known && titleOf(known);
    const count = s.resources.length + (s.sensitive?.length ?? 0);
    const about =
      s.git !== undefined ? tr`Repositories or groups: ${count}` : (s.about?.split(/[：:]/)[0] ?? s.hosts[0] ?? '');
    return {
      category: s.category ?? (s.git !== undefined ? 'code' : 'internal'),
      cells: [
        title(`systems/${s.name}`, vendor, s.name, about),
        statusMenu('system', { name: s.name, off: !!s.off, check: true }, state(s.off, missingFor(w, s) !== undefined)),
        s.git !== undefined || s.resources.length ? LEVELS.all : few(readersOf(w, s)),
        used(u?.count, u?.denied, tr`denied`),
        stamp(u?.last),
        '',
      ],
    };
  };
  const tool = ({ tool: t, off, level }: Enabled): Row => {
    const mine = calls.filter((c) => c.tool === t.name);
    const known = BUILTINS[t.use ?? ''];
    return {
      category: t.category ?? 'internal',
      cells: [
        title(`tools/${t.name}`, known && titleOf(known), t.name, t.description),
        statusMenu(
          'tool',
          { name: t.name, off: !!off, check: !!(t.mcp || t.check) },
          !off && loginProblem(w.state.secrets.logins, t)
            ? chip('warn', tr`Needs a sign-in`)
            : state(off, missingKeys(w.state.secrets, t).length > 0),
        ),
        level === 'all' ? LEVELS.all : few(admin.groups(t.name)),
        used(mine.length, mine.filter((c) => c.outcome === 'failed').length),
        stamp(mine[0]?.at),
        dropMenu(t.name),
      ],
    };
  };
  return [...systemsOf(w).map(system), ...store.list().map(tool)];
}

export function inUse(w: Web): Html {
  const all = rowsOf(w);
  const grouped = CATEGORIES.flatMap(([id, name]) => {
    const mine = all.filter((r) => r.category === id);
    return mine.length ? [[name], ...mine.map((r) => r.cells)] : [];
  });
  return card(
    tr`Connected systems`,
    table(
      [tr`System`, tr`Status`, tr`Groups that can use it`, tr`#Uses in 30 days`, tr`Last used`, ''],
      grouped,
      empty(tr`No systems connected yet`, tr`Once connected, agents can look up code, documents, logs and databases.`),
    ),
  );
}
