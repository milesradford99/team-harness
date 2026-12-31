// team-harness tool: manages server-side tools on the machine (D-79). Only usable by those who can log in to this
// machine (INV-12), and does the same as the admin console and the cards.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { TextFile } from '../contracts/index.ts';
import { createToolRunner } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { describeTool, type Level, parseTool, Runs, type Tool, ToolStore } from '../tools/index.ts';
import { Prompt } from './prompt.ts';
import { cliUser, type State } from './state.ts';
import { LEVELS, refuseBadTool, ToolAdmin, toolWarnings, writeNote } from './tool-admin.ts';
import { loginProblem, NOT_REVOKED, ToolLogins } from './tool-logins.ts';

export type ToolFlags = { yes?: boolean | undefined; for?: string | undefined; name?: string | undefined };

const loginsOf = (state: State) => new ToolLogins(state.db, state.secrets.logins);

function filesIn(dir: string, at = ''): TextFile[] {
  return readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => {
    const path = join(at, e.name);
    if (e.isDirectory()) return filesIn(dir, path);
    const file = join(dir, path);
    const data = readFileSync(file);
    if (!e.isFile() || data.includes(0))
      throw new Error(tr`${path} is not a text file; a tool's directory may only contain text files.`);
    const executable = (statSync(file).mode & 0o100) !== 0;
    return [{ path, content: data.toString('utf8'), ...(executable ? { executable } : {}) }];
  });
}

async function agreed(t: Tool, warnings: string[], yes = false): Promise<boolean> {
  console.log([tr`${t.name}:`, ...[...describeTool(t), ...warnings].map((l) => `  ${l}`)].join('\n'));
  if (yes) return true;
  const prompt = new Prompt();
  try {
    return await prompt.confirm(tr`Enable it`);
  } finally {
    prompt.close();
  }
}

/** all, named, sensitive, or the numbers of some groups. */
function audience(text: string | undefined): { level?: Level; groups: string[] } {
  if (text === undefined) return { groups: [] };
  if (Object.hasOwn(LEVELS, text)) return { level: text as Level, groups: [] };
  return { level: 'named', groups: text.split(/[,，\s]+/).filter(Boolean) };
}

async function enable(state: State, admin: ToolAdmin, store: ToolStore, dir: string, f: ToolFlags) {
  const t = parseTool(f.name ?? basename(resolve(dir)), filesIn(dir));
  refuseBadTool(state.db, t);
  const { level, groups } = audience(f.for);
  if (!level && !store.get(t.name))
    throw new Error(
      tr`--for is missing: all (all groups), named (only the groups named), sensitive, or numbers of groups.`,
    );
  if (!(await agreed(t, [...writeNote(t), ...toolWarnings(state.db, state.secrets, t)], f.yes)))
    return tr`Canceled; not enabled.`;
  admin.enable(t, level);
  for (const g of groups) admin.allow(t.name, g);
  return tr`Enabled the tool ${t.name}, effective immediately.`;
}

/** All tools offered by the MCP server, to help write actions. */
async function offered(state: State, t: Tool): Promise<string[]> {
  if (!t.mcp || loginProblem(state.secrets.logins, t)) return [];
  const runs = new Runs(createToolRunner(state.dataDir, 'cli'), state.secrets.forGateway, loginsOf(state));
  const all = await runs.offered(t);
  return [
    tr`All tools offered by the MCP server:`,
    ...all.map(
      (o) => tr`  ${o.name}${t.actions[o.name] ? tr` (allowed)` : ''}: ${(o.description ?? '').split('\n')[0]}`,
    ),
  ];
}

export async function toolCommand(state: State, words: string[], f: ToolFlags): Promise<string | undefined> {
  const store = new ToolStore(state.db);
  const admin = new ToolAdmin(state.db, cliUser());
  const [action, name] = words;
  if (!action) {
    const line = ({ tool: t, level, off }: ReturnType<typeof store.list>[number]) =>
      tr`${t.name}: ${t.description} (${off ? tr`now disabled` : LEVELS[level]}${level === 'all' ? '' : tr`: ${admin.groups(t.name).join(tr`, `) || tr`none named yet`}`})`;
    return store.list().map(line).join('\n') || tr`No tools are enabled yet. To add one, see docs/guides/tools.en.md.`;
  }
  if (!name) return undefined;
  if (action === 'enable') return enable(state, admin, store, name, f);
  const now = store.get(name);
  if (!now) return tr`The tool ${name} is not enabled.`;
  if (action === 'show') {
    const shown = [...describeTool(now.tool), ...toolWarnings(state.db, state.secrets, now.tool)];
    return [...shown, ...(await offered(state, now.tool))].join('\n');
  }
  if (action === 'for' && f.for) {
    const { level, groups } = audience(f.for);
    if (level) admin.setLevel(name, level);
    for (const g of groups) admin.allow(name, g);
    return tr`Changed who can use ${name}, effective immediately.`;
  }
  if (action === 'off' || action === 'on') {
    admin.turn(name, action === 'off');
    return action === 'off' ? tr`Disabled ${name}, effective immediately.` : tr`Enabled ${name} again.`;
  }
  if (action === 'remove') {
    admin.remove(name);
    const ended = await loginsOf(state).forget(name);
    return tr`Removed the tool ${name}. ${ended ? '' : NOT_REVOKED}`;
  }
  return undefined;
}
