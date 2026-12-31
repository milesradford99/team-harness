// Describes a manifest in plain words for admins: this is what they confirm when enabling it (D-79).

import { plural, tr } from '../lang/index.ts';
import { BUILTINS } from './builtin.ts';
import { describeCli } from './cli.ts';
import type { Manifest, Tool } from './manifest.ts';

const list = (r: Record<string, string>) =>
  Object.entries(r)
    .map(([k, v]) => tr`${v} (${k})`)
    .join(tr`, `) || tr`none`;

/** What a tool runs with, for admins. */
function sourceOf(m: Manifest): string {
  if (m.use) return tr`Built-in tool ${m.use} (${BUILTINS[m.use]?.vendor})`;
  if (m.mcp)
    return 'url' in m.mcp ? tr`MCP service at ${m.mcp.url}` : tr`MCP service started with: ${m.mcp.command.join(' ')}`;
  if (m.cli) return tr`Official command line ${m.cli.command}`;
  return tr`Runs ${m.run?.join(' ')}`;
}

/** There can be both a token from signing in and entered credentials. */
function keysOf({ login, keys }: Tool): string {
  if (!login) return list(keys);
  const scopes = login.scopes ? tr` (requested scopes: ${login.scopes.join(tr`, `)})` : '';
  return tr`Token from signing in${scopes}${Object.keys(keys).length ? tr` and ${list(keys)}` : ''}`;
}

/** The whole manifest, line by line in plain words: admins confirm this plus the full text of the program. */
export function describeTool(t: Tool): string[] {
  const sites = BUILTINS[t.use ?? '']?.sites ?? {};
  const hosts = t.resources.flatMap((r) => sites[r]?.browser ?? []);
  const access = { read: tr`reads`, write: tr`writes` };
  const actions = Object.entries(t.actions).map(([k, a]) => {
    const what = a.resource && tr`, resource ${a.resource}`;
    return tr`Action ${k}: ${access[a.access]}${what ?? ''}${a.description && tr`, ${a.description}`}`;
  });
  return [
    tr`Description: ${t.description}`,
    tr`Program: ${sourceOf(t)}`,
    tr`Credentials: ${keysOf(t)}`,
    tr`Addresses it can access: ${list(t.connect)}`,
    ...(hosts.length ? [tr`Opened in the signed-in browser: ${hosts.join(tr`, `)}`] : []),
    ...(Object.keys(t.env).length
      ? [
          tr`Environment variables: ${Object.entries(t.env)
            .map(([k, v]) => `${k}=${v}`)
            .join(tr`; `)}`,
        ]
      : []),
    ...(t.cli ? describeCli(t.cli) : actions),
    ...(t.resources.length
      ? [tr`${t.cli ? tr`Open products or subcommands` : tr`Allowed resources`}: ${t.resources.join(tr`, `)}`]
      : []),
    tr`At most ${t.timeout} ${plural(t.timeout, 'second')} per run`,
  ];
}
