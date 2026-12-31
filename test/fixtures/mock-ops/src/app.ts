// The API. Every resource is under /services/<service>:
//   GET  /services/<service>/logs?level=error&limit=20
//   GET  /services/<service>/flags        PUT  /services/<service>/flags/<flag>  {"enabled": true}
//   GET  /services/<service>/releases     POST /services/<service>/releases      {"version": "1.8.3"}
import type { IncomingMessage, RequestListener } from 'node:http';
import { type Service, seed } from './data.ts';

type Answer = [status: number, body: unknown];

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  for await (const c of req) body += c;
  const v: unknown = JSON.parse(body || '{}');
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function read(s: Service, what: string, q: URLSearchParams): Answer {
  if (what === 'flags') return [200, s.flags];
  if (what === 'releases') return [200, s.releases];
  if (what !== 'logs') return [404, { error: 'not found' }];
  const level = q.get('level');
  const limit = Math.max(1, Number(q.get('limit') ?? 20) || 20);
  return [200, s.logs.filter((l) => !level || l.level === level).slice(-limit)];
}

async function write(s: Service, req: IncomingMessage, what: string, name: string | undefined): Promise<Answer> {
  const body = await readJson(req);
  if (req.method === 'PUT' && what === 'flags' && name !== undefined) {
    if (!Object.hasOwn(s.flags, name)) return [404, { error: `no flag named ${name}` }];
    if (typeof body.enabled !== 'boolean') return [400, { error: 'enabled must be true or false' }];
    s.flags[name] = body.enabled;
    return [200, s.flags];
  }
  if (req.method === 'POST' && what === 'releases' && name === undefined) {
    if (typeof body.version !== 'string' || !body.version) return [400, { error: 'version is missing' }];
    const release = { version: body.version, by: 'ops', at: new Date().toISOString() };
    s.releases.push(release);
    return [201, release];
  }
  return [404, { error: 'not found' }];
}

export function createApp(token: string): RequestListener {
  const services = seed();
  return async (req, res) => {
    const reply = ([status, body]: Answer) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reply([401, { error: 'missing or invalid token' }]);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const [, name = '', what = '', item] = /^\/services\/([\w-]+)\/(\w+)(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
    const service = Object.hasOwn(services, name) ? services[name] : undefined;
    if (!service) return reply([404, { error: 'not found' }]);
    try {
      if (req.method === 'GET' && item === undefined) return reply(read(service, what, url.searchParams));
      return reply(await write(service, req, what, item));
    } catch {
      return reply([400, { error: 'the request body is not JSON' }]);
    }
  };
}
