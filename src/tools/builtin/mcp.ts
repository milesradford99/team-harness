// Connects to an MCP service: starts its process or connects to its address, lists its tools or calls one, and writes
// the result as text.
// The handshake and transport use the official SDK.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { tr } from '../../lang/index.ts';
import { viaProxy } from './http.ts';
import { env, type Input, serve } from './io.ts';

type Server = { command: string[] } | { url: string };

function transport(): Transport {
  const server = JSON.parse(env('TH_MCP')) as Server;
  if ('command' in server) {
    const [command = '', ...args] = server.command;
    const own = Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined && e[0] !== 'TH_MCP',
    );
    return new StdioClientTransport({ command, args, env: Object.fromEntries(own), stderr: 'inherit' });
  }
  const token = env('TOKEN');
  return new StreamableHTTPClientTransport(new URL(server.url), {
    fetch: viaProxy as unknown as typeof fetch,
    ...(token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {}),
  }) as Transport;
}

async function connected<T>(f: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'team-harness', version: '1' });
  await client.connect(transport());
  try {
    return await f(client);
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Text is given unchanged; images and the like cannot be seen on the command line, so only their presence is mentioned.
 */
function said({ content, structuredContent, isError }: CallToolResult): string {
  const parts = content.map((c) => {
    if (c.type === 'text') return c.text;
    if (c.type === 'resource' && 'text' in c.resource) return c.resource.text;
    if (c.type === 'resource_link') return tr`[Resource ${c.uri}]`;
    return tr`[${c.type}, not shown]`;
  });
  const out = parts.join('\n') || (structuredContent ? JSON.stringify(structuredContent) : '');
  if (isError) throw new Error(out || tr`The MCP service returned an error without giving a reason`);
  return out;
}

await serve({
  list: () =>
    connected(async (c) => {
      const all = [];
      let cursor: string | undefined;
      do {
        const r = await c.listTools(cursor ? { cursor } : {});
        all.push(...r.tools);
        cursor = r.nextCursor;
      } while (cursor);
      return JSON.stringify(all.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
    }),
  call: ({ name, args }: Input) =>
    connected(async (c) => {
      const o = { timeout: 590_000 };
      return said((await c.callTool({ name: String(name), arguments: args as Input }, undefined, o)) as CallToolResult);
    }),
});
