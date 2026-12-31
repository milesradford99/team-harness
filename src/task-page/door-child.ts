// The process at the port (D-96, INV-20): HTTP is parsed here, so a flaw in parsing cannot reach the data and keys of
// the service. It only does two things: send the few files of the page it got when started,
// and pass encrypted content to the service and the answer back, without being able to see what it is. Started by
// door.ts, with standard input and output as the channel to the service; it exits when the channel breaks.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type DoorSetup, MAX_POST, pack, Unpacker } from './wire.ts';

/**
 * Against connections that stay open and say nothing. A request on a local network never takes this long, and the page
 * reconnects after being disconnected.
 */
const [HEADERS_MS, REQUEST_MS] = [10_000, 30_000];
/**
 * Against connections using up the resources of the system; a phone uses a few at a time, so this is enough for dozens
 * of people. When it is full, new connections cannot be opened and the page says it cannot connect.
 */
const MAX_CONNECTIONS = 500;

const HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const waiting = new Map<number, ServerResponse>();
let seq = 0;

async function bodyOf(req: IncomingMessage): Promise<Buffer | undefined> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const p of req) {
    n += (p as Buffer).length;
    if (n > MAX_POST) return undefined;
    parts.push(p as Buffer);
  }
  return Buffer.concat(parts);
}

async function ask(req: IncomingMessage, res: ServerResponse) {
  const body = await bodyOf(req);
  if (!body) return void res.writeHead(413, { ...HEADERS, connection: 'close' }).end();
  // The number only has 4 bytes and starts over when used up; anything that old was answered long ago.
  seq = (seq % 0xffff_ffff) + 1;
  const i = seq;
  waiting.set(i, res);
  res.on('close', () => waiting.delete(i));
  process.stdout.write(pack(i, 0, body));
}

function open({ host, port, files }: DoorSetup) {
  const server = createServer({ headersTimeout: HEADERS_MS, requestTimeout: REQUEST_MS }, (req, res) => {
    if (req.method === 'POST' && req.url === '/ask') return void ask(req, res).catch(() => res.destroy());
    const [path = '/'] = (req.url ?? '/').split('?', 1);
    const file = req.method === 'GET' && Object.hasOwn(files, path) ? files[path] : undefined;
    if (!file) return void res.writeHead(404, HEADERS).end();
    const { type, body, tag } = file;
    const head = { ...HEADERS, 'content-type': type, 'cache-control': 'no-cache', etag: `"${tag}"` };
    if (req.headers['if-none-match'] === head.etag) return void res.writeHead(304, head).end();
    res.writeHead(200, head).end(body);
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.on('error', (e) => {
    process.stderr.write(e.message);
    process.exit(1);
  });
  server.listen(port, host, () => process.stdout.write(pack(0, 0)));
}

const reader = new Unpacker(Number.POSITIVE_INFINITY, (i, status, body) => {
  if (i === 0) return open(JSON.parse(body.toString('utf8')) as DoorSetup);
  const res = waiting.get(i);
  res
    ?.writeHead(status, { ...HEADERS, 'content-type': 'application/octet-stream', 'cache-control': 'no-store' })
    .end(body);
});
process.stdin.on('data', (b: Buffer) => reader.push(b));
process.stdin.on('close', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
