// What the `th` command (D-79) and `th-repo` (D-127) connect to. Like the model relay (gateway/relay.ts), it only listens on this machine
// and only accepts the one-time tag added by the gateway:
// the tag stands for the attribution of this turn and is void after one use, so nothing written in the sandbox can pass
// for someone else, and other processes on this machine cannot call it (INV-07).
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AttachedFile } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { MAX_ATTACHED, readAttached } from './attached.ts';
import type { Caller, Reply } from './call.ts';

export const TOOL_HEADER = 'x-th-tools';
export const TOOL_PATH = '/th';
export const REPO_PATH = '/repos';
const TAG_TTL_MS = 2 * 60 * 1000;
/** The arguments plus the files converted to Base64. */
const MAX_BODY = 1024 * 1024 + Math.ceil(MAX_ATTACHED * 1.4);

export type Answer = (who: Caller, words: string[], files: AttachedFile[]) => Promise<Reply>;

export interface ToolEndpoint {
  /** The address used in the sandbox, written as 0.0.0.0 for the same reason as the model relay. */
  readonly url: string;
  readonly host: string;
  /** The headers the gateway adds when it lets a call pass. */
  tag(who: Caller): [string, string];
  close(): Promise<void>;
}

/** The number of arguments, each argument, and the name and content of each file, all followed by a null character. */
async function bodyOf(req: IncomingMessage): Promise<{ words: string[]; files: AttachedFile[] } | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size <= MAX_BODY) chunks.push(c);
  }
  if (size > MAX_BODY) return undefined;
  const [count, ...parts] = Buffer.concat(chunks).toString('utf8').split('\0').slice(0, -1);
  const n = Number(count);
  return { words: parts.slice(0, n), files: readAttached(parts.slice(n)) };
}

function reply(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text && !text.endsWith('\n') ? `${text}\n` : text);
}

/** answers: by path. */
export async function startEndpoint(answers: Record<string, Answer>): Promise<ToolEndpoint> {
  const tags = new Map<string, { who: Caller; until: number }>();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const tag = String(req.headers[TOOL_HEADER] ?? '');
    const known = tags.get(tag);
    tags.delete(tag);
    const answer = Object.hasOwn(answers, req.url ?? '') ? answers[req.url as string] : undefined;
    if (!known || known.until < Date.now() || req.method !== 'POST' || !answer) {
      req.resume();
      return reply(res, 403, tr`Only requests that came through the Team Harness gateway are accepted`);
    }
    const body = await bodyOf(req);
    if (!body) return reply(res, 413, tr`The arguments and files are too large`);
    const r = await answer(known.who, body.words, body.files);
    reply(res, r.ok ? 200 : 422, r.text);
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      console.error(tr`A tool call went wrong: ${e.message}`);
      if (res.headersSent) res.destroy();
      else reply(res, 500, tr`Internal error of the service; try again later`);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://0.0.0.0:${port}`,
    host: `0.0.0.0:${port}`,
    tag(who) {
      const now = Date.now();
      for (const [k, v] of tags) if (v.until < now) tags.delete(k);
      const t = randomBytes(18).toString('base64url');
      tags.set(t, { who, until: now + TAG_TTL_MS });
      return [TOOL_HEADER, t];
    },
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
