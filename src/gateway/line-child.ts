// The process without network (D-77, INV-16): sends model requests on behalf of the relay. It runs in a sandbox without
// a network card and only sees two local sockets:
// one receives requests from the service, the other leads to the VPN proxy. The handshake with the ISP and TLS with the
// model service both happen here. Started by line-process.ts.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import { text } from 'node:stream/consumers';
import { dialer, LineError } from './line.ts';
import { type ChildSetup, FAILED, sender, TO } from './line-send.ts';

async function pass(net: ReturnType<typeof sender>, req: IncomingMessage, res: ServerResponse) {
  const { [TO]: to, ...headers } = req.headers;
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  try {
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c as Buffer);
    const method = req.method ?? 'GET';
    const up = await net.raw(String(to), { method, headers, body: Buffer.concat(parts), signal: gone.signal });
    res.writeHead(up.statusCode ?? 502, up.rawHeaders);
    res.flushHeaders();
    // If it breaks off halfway, also cut the connection to the service, so that it knows the answer is incomplete.
    pipeline(up, res, () => {});
  } catch (e) {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { [FAILED]: e instanceof LineError ? 'line' : 'target' });
    res.end(e instanceof LineError ? e.why : (e as Error).message || (e as NodeJS.ErrnoException).code);
  }
}

const { line, inbox, outbox } = JSON.parse(await text(process.stdin)) as ChildSetup;
const net = sender(dialer(line, outbox));
const server = createServer((req, res) => void pass(net, req, res));
// The model may think for a long time before answering; that is not a timeout.
server.requestTimeout = 0;
server.listen(inbox, () => process.stdout.write('ready\n'));
