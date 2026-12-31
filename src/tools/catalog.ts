// How tools are presented to the agent (D-79): the system prompt only has a catalog of limited size, and usage is given
// when asked for. However many tools there are, they take no more context.
import type { Cli } from './cli.ts';
import type { Action, Param, Tool } from './manifest.ts';
import { paceRules } from './pace.ts';
import { siteOf } from './run.ts';

/**
 * The most characters in the catalog, which is in the context every turn. 2000 is about 40 tools; beyond that they are
 * looked up when needed.
 */
const MAX_GUIDE = 2000;
const MAX_FOUND = 20;

const ACCESS = { read: 'Reads', write: 'Writes' };
const actionsOf = (t: Tool) =>
  Object.entries(t.actions)
    .map(([k, a]) => (a.access === 'write' ? `${k} (write)` : k))
    .join(', ');

/** Which websites are open that need an account to be logged in (D-93). */
const loggedIn = (t: Tool) =>
  (t.use ? t.resources : []).flatMap((r) => {
    const s = siteOf(t, r);
    return s?.browser ? [s.label] : [];
  });
const careful = (t: Tool) => {
  const sites = loggedIn(t);
  return sites.length
    ? `. ${sites.join(', ')} ${sites.length > 1 ? 'use' : 'uses'} a real account shared by the team, which can be banned for overuse. Run th help ${t.name} and read the limits before using ${sites.length > 1 ? 'them' : 'it'}`
    : '';
};

/**
 * Whether it can write. The actions themselves are not in the catalog: Notion alone has 21, taking the space of ten
 * tools (D-111).
 */
const accessOf = (t: Tool) =>
  Object.values(t.actions).some((a) => a.access === 'write') ? 'reads and writes' : 'read-only';

/** One line on what it is and how to use it. */
const lineOf = (t: Tool, name = t.name, detail = accessOf(t)) =>
  t.cli
    ? `${t.name}: ${t.description} (run the command ${name} directly, available: ${t.resources.join(', ') || 'all subcommands'})`
    : `${t.name}: ${t.description} (${detail})`;

const HOW = [
  '# Server-side tools',
  '',
  'These tools run outside the sandbox, and the platform keeps their credentials. Use those marked "run the command … directly" as officially documented, without signing in or configuring anything. Call the others through `th`: `th help <tool>` shows the usage, and `th search <keyword>` searches the descriptions.',
  'Results go to standard output, so they can be piped or saved to a file. Save long ones to a file first, then read the parts you need. Writing may need an approval; if it is refused, follow the message.',
  '',
];
const LOOK = [
  '# Server-side tools',
  '',
  'You cannot call these tools yourself, but the tasks you start can. When a request needs one, start a task.',
  '',
];

/**
 * Which commands of the same name go into the sandbox: every official command line can be called by its tool name, and
 * also by its command name if only one tool uses that command.
 * With two accounts (such as `aliyun-prod` and `aliyun-test`) each has its own tool name, and nobody guesses which is
 * meant.
 */
export function commandsOf(tools: Tool[]): Record<string, string> {
  const clis = tools.filter((t) => t.cli);
  const only = (command: string) => clis.filter((t) => t.cli?.command === command).length === 1;
  return Object.fromEntries([
    ...clis.flatMap((t) => (t.cli && only(t.cli.command) ? [[t.cli.command, t.name]] : [])),
    ...clis.map((t) => [t.name, t.name]),
  ]);
}

/**
 * One per line; if the descriptions do not fit, only names are given, and if the names do not fit either, as many as
 * possible with the total.
 */
export function guideText(tools: Tool[], look: boolean): string {
  if (!tools.length) return '';
  const head = (look ? LOOK : HOW).join('\n');
  const direct = commandsOf(tools);
  const nameOf = (t: Tool) => Object.keys(direct).find((c) => direct[c] === t.name && c === t.cli?.command) ?? t.name;
  const lines = tools.map((t) => `- ${lineOf(t, nameOf(t))}${look ? '' : careful(t)}`);
  let room = MAX_GUIDE - head.length;
  if (lines.join('\n').length <= room) return head + lines.join('\n');
  // Every tool gets room for at least its name; the rest goes to descriptions from the front.
  const more = look ? '' : ' (`th list` shows their descriptions)';
  room -= tools.reduce((n, t) => n + t.name.length + 2, 0) + 120;
  let count = 0;
  for (const l of lines) {
    if (l.length + 1 > room) break;
    room -= l.length + 1;
    count++;
  }
  const names: string[] = [];
  let used = head.length + 120;
  for (const { name } of tools.slice(count)) {
    if (used + name.length + 2 > MAX_GUIDE) break;
    used += name.length + 2;
    names.push(name);
  }
  const rest = `${names.join(', ')}${count + names.length < tools.length ? ' and more' : ''}`;
  return `${head}${lines
    .slice(0, count)
    .map((l) => `${l}\n`)
    .join('')}${tools.length} tools in total. For the rest, only the names${more}: ${rest}`;
}

/** `th list` is only seen when asked for, so it also lists the actions. */
export const listText = (tools: Tool[]) =>
  tools.map((t) => lineOf(t, t.name, actionsOf(t)) + careful(t)).join('\n') || 'This group has no tools available.';

/** Every word must appear in the name, description, actions or parameters; matches in the name come first. */
export function searchText(tools: Tool[], words: string[]): string {
  const want = words.flatMap((w) => w.toLowerCase().split(/\s+/)).filter(Boolean);
  if (!want.length) return listText(tools);
  const hits = tools.flatMap((t) => {
    const actions = Object.entries(t.actions);
    const deep = [t.name, t.description, ...actions.flatMap(([k, a]) => [k, a.description, ...Object.keys(a.input)])];
    const all = deep.join('\n').toLowerCase();
    if (!want.every((w) => all.includes(w))) return [];
    const matched = actions.filter(([k, a]) => want.some((w) => `${k} ${a.description}`.toLowerCase().includes(w)));
    const score = want.filter((w) => t.name.includes(w)).length;
    return [
      {
        score,
        text: [`${t.name}: ${t.description}`, ...matched.map(([k, a]) => `  ${k}: ${a.description}`)].join('\n'),
      },
    ];
  });
  if (!hits.length) return 'No tool matches. Try another keyword, or see all of them with th list.';
  const shown = hits.sort((a, b) => b.score - a.score).slice(0, MAX_FOUND);
  const rest =
    hits.length > shown.length
      ? [`${hits.length} in total, only the first ${MAX_FOUND} are shown. Add a keyword to narrow it down.`]
      : [];
  return [...shown.map((h) => h.text), ...rest].join('\n');
}

const TYPE: Record<Param['type'], string> = {
  string: 'text',
  number: 'number',
  boolean: 'true|false',
  json: 'JSON',
  file: 'file',
};
const flag = ([k, p]: [string, Param]) => {
  const s = `--${k} <${p.options?.join('|') ?? TYPE[p.type]}>`;
  return p.optional ? `[${s}]` : s;
};

function usage(tool: string, name: string, a: Action): string[] {
  const input = Object.entries(a.input);
  return [
    `th ${[tool, name, ...input.map(flag)].join(' ')}`,
    `  ${a.description ? `${a.description}. ` : ''}${ACCESS[a.access]}${a.access === 'write' ? '. Without access it needs an approval, after which it has to be run with exactly the same parameters' : ''}`,
    ...input.map(([k, p]) => `  --${k}  ${p.description || TYPE[p.type]}`),
  ];
}

function cliHelp(t: Tool, cli: Cli): string {
  const at = t.resources[0] ?? '<command>';
  const sites = loggedIn(t);
  return [
    `${t.name}: ${t.description}`,
    ...(sites.length ? ['', ...paceRules(sites), ''] : []),
    `This is the official ${cli.command} command line, running on the server. Run ${t.name} ${at} … directly, or th ${t.name} ${at} …`,
    ...(t.resources.length ? [`Available products or subcommands: ${t.resources.join(', ')}`] : []),
    `Read-only, run right away: ${cli.read.join(', ')}`,
    ...(cli.write.length
      ? [
          `${cli.closed ? 'Writes, which need an approval without access' : 'Exceptions that count as writes'}: ${cli.write.join(', ')}`,
        ]
      : []),
    cli.closed
      ? 'Other commands are not available'
      : 'All others are writes. Without access they need an approval, after which exactly the same command has to be run',
    ...(cli.refuse.length ? [`Parameters that cannot be used: ${cli.refuse.join(', ')}`] : []),
    '',
    `Official usage: ${t.name} ${at} --help`,
    'Write the words of the command first and the parameters after them. Workspace files named in it are sent along: use relative paths, 20 MB in total at most, without directories, hidden files or absolute paths. It cannot write results to a file, so use standard output. A parameter value of - is read from standard input.',
  ].join('\n');
}

export function helpText(t: Tool): string {
  if (t.cli) return cliHelp(t, t.cli);
  return [
    `${t.name}: ${t.description}`,
    ...(t.resources.length ? [`Available resources: ${t.resources.join(', ')}`] : []),
    '',
    ...Object.entries(t.actions).flatMap(([k, a]) => [...usage(t.name, k, a), '']),
    'A parameter value of - is read from standard input, for example: th <tool> <action> --<parameter> - < file',
  ].join('\n');
}

export const actionHelp = (t: Tool, name: string) => usage(t.name, name, t.actions[name] as Action).join('\n');
