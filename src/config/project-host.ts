// The service acting as git remote for projects without one (D-87): only listens on this machine and hands requests to
// git's own http-backend.
// In sandbox mode it only accepts the one-time tag added by the gateway, which has asked policy who may read and write
// (INV-02, INV-07); direct mode has no gateway, so it checks a password in the address that changes with every start.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tr } from '../lang/index.ts';
import { HARNESS, LOCAL, type Projects } from './projects.ts';

const HEADER = 'x-th-git';
const TAG_TTL_MS = 2 * 60_000;
/** The size limit of a single push. */
const MAX_PUSH = 200 * 1024 * 1024;

/**
 * Given through environment variables, which the repository's own settings cannot override: run no hooks, never clean
 * up objects (clones in threads refer to them), check for broken objects, forbid rewriting history.
 */
const CONFIG = {
  'core.hooksPath': '/dev/null',
  'gc.auto': '0',
  'maintenance.auto': 'false',
  'receive.autogc': 'false',
  'receive.fsckObjects': 'true',
  'receive.denyNonFastForwards': 'true',
  'receive.maxInputSize': String(MAX_PUSH),
  'http.receivepack': 'true',
};
/**
 * The memory branch of the Harness repository has the notes of every group, so it can be neither seen nor pushed to
 * (INV-06).
 */
const HIDDEN: [string, string][] = [['transfer.hideRefs', 'refs/heads/memory']];

function envOf(name: string): Record<string, string> {
  const config = [...Object.entries(CONFIG), ...(name === HARNESS ? HIDDEN : [])];
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: '/nonexistent',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(
      config.flatMap(([k, v], i) => [
        [`GIT_CONFIG_KEY_${i}`, k],
        [`GIT_CONFIG_VALUE_${i}`, v],
      ]),
    ),
  };
}

export interface ProjectHost {
  /** The system name projects are registered under in the permissions. */
  readonly system: string;
  /** The host used in the sandbox, written as 0.0.0.0 for the same reason as the model relay. */
  readonly host: string;
  /** On the agent's side, `team-harness://` is rewritten to it. */
  readonly url: string;
  /** The headers the gateway adds when it lets a request pass. */
  tag(): [string, string];
  /** For projects that moved, requests only get the new address. */
  moved(name: string): boolean;
  close(): Promise<void>;
}

const text = (v: string | string[] | undefined) => String(v ?? '');

interface Ask {
  name: string;
  what: string;
  query: string;
}

/** Passes the request on to http-backend following CGI. The answer is complete when this returns. */
async function serve(root: string, { name, what, query }: Ask, req: IncomingMessage, res: ServerResponse) {
  const h = req.headers;
  // Version 2 of the protocol allows fetching unadvertised commits by id, so hidden branches could not be hidden; this
  // repository therefore only uses the old version.
  const protocol = name === HARNESS ? undefined : h['git-protocol'];
  const p = spawn('git', ['http-backend'], {
    env: {
      ...envOf(name),
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: req.method,
      PATH_INFO: `/${name}.git/${what}`,
      QUERY_STRING: query,
      CONTENT_TYPE: text(h['content-type']),
      HTTP_CONTENT_ENCODING: text(h['content-encoding']),
      // Large pushes come in chunks without a length; http-backend reads until the end.
      ...(h['content-length'] ? { CONTENT_LENGTH: h['content-length'] } : {}),
      ...(protocol ? { GIT_PROTOCOL: text(protocol) } : {}),
      REMOTE_USER: 'team-harness',
      REMOTE_ADDR: '127.0.0.1',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ended = new Promise<void>((done) => {
    p.on('error', () => done());
    p.on('close', () => done());
  });
  // If the other side breaks off, no process stays behind.
  res.on('close', () => p.kill());
  p.stdin.on('error', () => {});
  req.pipe(p.stdin);
  let head = Buffer.alloc(0);
  for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
    if (res.headersSent) {
      if (!res.write(chunk) && !res.destroyed) await Promise.race([once(res, 'drain'), once(res, 'close')]);
      continue;
    }
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) continue;
    const lines = head.subarray(0, end).toString().split('\r\n');
    const pairs = lines.map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]);
    const { Status = '200', ...headers } = Object.fromEntries(pairs) as Record<string, string>;
    res.writeHead(Number.parseInt(Status, 10), headers);
    res.write(head.subarray(end + 4));
  }
  await ended;
}

/** direct: for direct mode, without a tag but with a password in the address. */
export async function startProjectHost(projects: Projects, { direct = false } = {}): Promise<ProjectHost> {
  const secret = randomBytes(18).toString('base64url');
  const tags = new Map<string, number>();
  const allowed = (req: IncomingMessage, first: string) => {
    if (direct) return first === secret;
    const tag = text(req.headers[HEADER]);
    const until = tags.get(tag) ?? 0;
    tags.delete(tag);
    return until > Date.now();
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const say = (status: number, message: string) => {
      req.resume();
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(`${message}\n`);
    };
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [first = '', ...rest] = url.pathname.slice(1).split('/');
    if (!allowed(req, first)) return say(403, tr`Only requests from Team Harness are accepted`);
    const path = direct ? rest.join('/') : [first, ...rest].join('/');
    const m = /^([a-z0-9-]+)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(path);
    const [, name = '', what = ''] = m ?? [];
    const p = projects.get(name);
    if (!p || p.deleted) return say(404, tr`There is no such project`);
    if (p.moved) {
      // git only follows redirects on the first request and uses the new address from then on.
      if (what !== 'info/refs') return say(410, tr`This project has moved to ${p.moved.url}`);
      req.resume();
      return void res.writeHead(301, { location: `${p.moved.url}/${what}${url.search}` }).end();
    }
    await serve(projects.root, { name, what, query: url.search.slice(1) }, req, res);
    if (what === 'git-receive-pack') await projects.settle(name);
    if (!res.headersSent) return say(500, tr`Internal error of the service; try again later`);
    res.end();
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      console.error(tr`[projects] Error while handling a git request: ${e.message}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    system: LOCAL,
    host: `0.0.0.0:${port}`,
    url: direct ? `http://127.0.0.1:${port}/${secret}/` : `http://0.0.0.0:${port}/`,
    tag() {
      const now = Date.now();
      for (const [k, until] of tags) if (until < now) tags.delete(k);
      const t = randomBytes(18).toString('base64url');
      tags.set(t, now + TAG_TTL_MS);
      return [HEADER, t];
    },
    moved: (name) => projects.get(name)?.moved !== undefined,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
