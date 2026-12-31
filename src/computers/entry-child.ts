// The entry computers connect to (D-85, INV-18), a process of its own: handshakes, certificates and HTTP are all parsed
// here, so a flaw in parsing cannot reach the credentials and data of the service.
// It does not understand the messages and only passes bytes to the service. Started by entry.ts, with standard input
// and output as the channel to the service; it exits when the channel breaks.
//
// Two ports: the main one only accepts paired certificates and disconnects others during the handshake; the one for
// pairing is normally closed and only opens while someone is pairing.
import { constants } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { createServer, type TLSSocket } from 'node:tls';
import { encode, FrameReader, type Head, pieces } from './frames.ts';

export interface EntrySetup {
  key: string;
  cert: string;
  host: string;
  port: number;
}

const HANDSHAKE_MS = 10_000;
const DROP_MS = 1000;
const MAX_CONNECTIONS = 200;
/** What is handed in when pairing is only a certificate and a name. */
const MAX_POST = 16 * 1024;

const tell = (head: Head, body?: Uint8Array) => process.stdout.write(encode(head, body));
const die = (why: string) => {
  process.stderr.write(why);
  process.exit(1);
};

function openMain({ host, port, ...own }: EntrySetup) {
  const sockets = new Map<number, TLSSocket>();
  let seq = 0;
  // No session tickets: otherwise an old ticket would still work after unpairing.
  const context = (ca: string[]) => ({ ...own, ca, secureOptions: constants.SSL_OP_NO_TICKET });
  const server = createServer(
    {
      ...context([]),
      ...{ requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', handshakeTimeout: HANDSHAKE_MS },
    },
    (socket) => {
      const c = ++seq;
      const { fingerprint256 } = socket.getPeerCertificate();
      socket.on('error', () => {});
      if (!socket.authorized || !fingerprint256) return socket.destroy();
      sockets.set(c, socket);
      socket.setNoDelay(true);
      tell({ t: 'open', c, fingerprint: fingerprint256 });
      socket.on('data', (b) => {
        let ready = true;
        for (const p of pieces(b)) ready = tell({ t: 'data', c }, p);
        if (ready) return;
        socket.pause();
        process.stdout.once('drain', () => socket.resume());
      });
      socket.on('close', () => {
        sockets.delete(c);
        tell({ t: 'close', c });
      });
    },
  );
  server.maxConnections = MAX_CONNECTIONS;
  server.on('tlsClientError', () => {});
  server.on('error', (e) => die(e.message));
  return {
    /**
     * Only listens after getting the first list, or paired computers would look like strangers right after the start.
     */
    allow: (certs: string[]) => {
      server.setSecureContext({ ...context(certs), minVersion: 'TLSv1.3' });
      if (!server.listening) server.listen(port, host);
    },
    write: (c: number, body: Buffer) => void sockets.get(c)?.write(body),
    /** Sends what was already written first. */
    drop: (c: number) => {
      const socket = sockets.get(c);
      socket?.end();
      setTimeout(() => socket?.destroy(), DROP_MS).unref();
    },
  };
}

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

function pairingPort({ host, port, ...own }: EntrySetup) {
  const waiting = new Map<number, ServerResponse>();
  let seq = 0;
  // The curl that comes with Windows 10 does not support TLS 1.3.
  const server = createHttps({ ...own, minVersion: 'TLSv1.2', handshakeTimeout: HANDSHAKE_MS }, async (req, res) => {
    const i = ++seq;
    const body = await bodyOf(req).catch(() => undefined);
    if (!body) return res.destroy();
    waiting.set(i, res);
    res.on('close', () => {
      if (waiting.delete(i)) tell({ t: 'gone', i });
    });
    tell({ t: 'http', i, method: req.method, path: req.url }, body);
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.on('error', (e) => die(e.message));
  return {
    set(open: boolean) {
      if (open && !server.listening) server.listen(port + 1, host, () => tell({ t: 'pairing' }));
      if (open || !server.listening) return;
      server.close();
      // The last answer may still be on its way.
      setTimeout(() => server.listening || server.closeAllConnections(), DROP_MS).unref();
    },
    /** Large content comes in several messages, the last one with end. */
    reply(i: number, { status, end }: Head, body: Buffer) {
      const res = waiting.get(i);
      if (!res) return;
      if (!res.headersSent) res.writeHead(Number(status), { 'content-type': 'text/plain; charset=utf-8' });
      res.write(body);
      if (!end) return;
      waiting.delete(i);
      res.end();
    },
  };
}

let main: ReturnType<typeof openMain> | undefined;
let pairing: ReturnType<typeof pairingPort> | undefined;
const reader = new FrameReader((head, body) => {
  const c = Number(head.c);
  if (head.t === 'setup') {
    main = openMain(head.setup as EntrySetup);
    pairing = pairingPort(head.setup as EntrySetup);
    tell({ t: 'ready' });
  } else if (head.t === 'allow') main?.allow(head.certs as string[]);
  else if (head.t === 'data') main?.write(c, body);
  else if (head.t === 'drop') main?.drop(c);
  else if (head.t === 'pairing') pairing?.set(!!head.open);
  else if (head.t === 'reply') pairing?.reply(Number(head.i), head, body);
});
process.stdin.on('data', (b: Buffer) => reader.push(b));
process.stdin.on('close', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
