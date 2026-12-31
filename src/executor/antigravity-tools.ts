// Tools for one turn in Antigravity (D-70): it only takes MCP, so an HTTP MCP server runs on this machine and closes
// when the turn ends. Registering and running tools is shared with Claude Code (turn-tools.ts). It also adds the search
// tools that read-only sessions lack: Antigravity no longer has its own and searches by running commands (D-69).
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isAbsolute, resolve } from 'node:path';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import type { TurnTool } from '../contracts/index.ts';
import { claudeTools, SERVER } from './turn-tools.ts';

type Transport = Parameters<McpSdkServerConfigWithInstance['instance']['connect']>[0];
type Message = Parameters<Transport['send']>[0];

/** Every request is answered on its own, without keeping a session (MCP's Streamable HTTP). */
class HttpTransport implements Transport {
  onmessage?: NonNullable<Transport['onmessage']>;
  onclose?: () => void;
  readonly #waiting = new Map<unknown, ServerResponse>();

  async start() {}
  async close() {
    this.onclose?.();
  }
  async send(m: Message) {
    const id = 'id' in m ? m.id : undefined;
    const r = this.#waiting.get(id);
    this.#waiting.delete(id);
    r?.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(m));
  }

  async take(q: IncomingMessage, r: ServerResponse) {
    if (q.method !== 'POST') return void r.writeHead(405).end();
    let body = '';
    for await (const d of q.setEncoding('utf8')) body += d;
    const m = JSON.parse(body) as Message;
    if ('id' in m && 'method' in m) this.#waiting.set(m.id, r);
    else r.writeHead(202).end();
    this.onmessage?.(m);
  }
}

export interface ToolServer {
  /** Goes into mcpServers of session/new. */
  servers: object[];
  close(): void;
}

/** Only listens on this machine and needs a one-time secret; not started if there are no tools. */
export async function serveTools(tools: TurnTool[]): Promise<ToolServer> {
  const made = claudeTools(tools)[SERVER] as McpSdkServerConfigWithInstance | undefined;
  if (!made) return { servers: [], close: () => {} };
  const token = `Bearer ${randomBytes(24).toString('hex')}`;
  const transport = new HttpTransport();
  await made.instance.connect(transport);
  const server = createServer((q, r) => {
    if (q.headers.authorization !== token) return void r.writeHead(401).end();
    transport.take(q, r).catch(() => r.writeHead(400).end());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    servers: [{ type: 'http', name: SERVER, url, headers: [{ name: 'Authorization', value: token }] }],
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

/**
 * One search must not dump a whole repository into the conversation: 400 characters per line and at most 200 lines,
 * about 80 KB in all. The result says when something was cut and asks for a narrower search.
 */
const MAX_LINES = 200;
const MAX_LINE = 400;
const SKIP = ['.git', 'node_modules'];

/**
 * The system's own commands do the searching: the model writes the regular expression, and a bad one can run for a very
 * long time, which must not happen inside the service's process.
 */
function found(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((done, fail) => {
    execFile(command, args, { cwd, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (e, stdout, stderr) => {
      // Exit code 1 means nothing was found. If some files could not be read, what was found is still returned.
      const cut = e?.killed || (e?.code as unknown) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      if (e && !cut && !stdout && e.code !== 1) return fail(new Error(stderr.trim().slice(0, 300) || e.message));
      const lines = stdout.split('\n').filter(Boolean);
      const more =
        cut || lines.length > MAX_LINES
          ? [`(Too many results, only the first ${MAX_LINES} are shown. Narrow the search)`]
          : [];
      const shown = lines.slice(0, MAX_LINES).map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l));
      done([...shown, ...more].join('\n') || 'Nothing found.');
    });
  });
}

/** Search tools for read-only sessions, matching Claude Code's Glob and Grep. */
export function searchTools(cwd: string): TurnTool[] {
  // As an absolute path it cannot be taken for a command line option.
  const at = (path: unknown) => (path ? (isAbsolute(`${path}`) ? `${path}` : resolve(cwd, `${path}`)) : cwd);
  const path = {
    type: 'string',
    description: 'The directory to search, the current working directory by default',
    optional: true,
  } as const;
  return [
    {
      name: 'find_files',
      description: 'Finds files by name and returns their full paths. Skips .git and node_modules.',
      readOnly: true,
      input: { name: { type: 'string', description: 'The file name; * and ? can be used, as in *.ts' }, path },
      call: ({ name, path: p }) => {
        const skip = SKIP.flatMap((d, i) => [...(i ? ['-o'] : []), '-name', d]);
        return found(
          'find',
          [at(p), '(', ...skip, ')', '-prune', '-o', '-type', 'f', '-name', `${name}`, '-print'],
          cwd,
        );
      },
    },
    {
      name: 'search_text',
      description:
        'Searches the content of files and returns the path, line number and line of each match. Skips .git and node_modules.',
      readOnly: true,
      input: {
        pattern: { type: 'string', description: 'An extended regular expression (grep -E)' },
        path,
        files: { type: 'string', description: 'Search only files with matching names, such as *.ts', optional: true },
      },
      call: ({ pattern, path: p, files }) =>
        found(
          'grep',
          [
            ...['-rnIE', ...SKIP.map((d) => `--exclude-dir=${d}`), ...(files ? [`--include=${files}`] : [])],
            ...['-e', `${pattern}`, '--', at(p)],
          ],
          cwd,
        ),
    },
  ];
}
