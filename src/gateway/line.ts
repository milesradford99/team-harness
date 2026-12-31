// The network line (D-77): goes out through the local HTTP proxy of the VPN software, then through the SOCKS5 of the
// ISP if there is one, and then to the target.
// This is the only way: if any part fails it throws LineError and never uses another exit. The target's domain is
// passed on unchanged for the line to resolve, not looked up on this machine.
import { connect, isIPv6, type Socket } from 'node:net';
import { tr } from '../lang/index.ts';

export interface Line {
  /** The local proxy of the VPN software, such as http://127.0.0.1:7890. */
  proxy: string;
  isp?: { host: string; port: number; user?: string; password?: string };
}

/** In threads and logs, these words are how a problem of the line is recognized (progress.ts of the executor). */
export const LINE_DOWN = tr`The network line is down`;

export class LineError extends Error {
  readonly why: string;

  constructor(why: string) {
    super(tr`${LINE_DOWN}: ${why}`);
    this.why = why;
  }
}

/** Connects to the target and returns a connection ready for use. */
export type Dial = (host: string, port: number) => Promise<Socket>;

/** The longest wait for each part. */
const STEP_MS = 15_000;

/** Reads exactly n bytes and leaves the rest in the connection. */
export function take(s: Socket, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (then: () => void) => {
      s.off('readable', look).off('close', gone).off('end', gone).off('error', gone);
      then();
    };
    const gone = () => done(() => reject(new Error(tr`there was no response, or the connection was closed`)));
    const look = () => {
      const b: Buffer | null = s.read(n);
      if (b)
        done(() =>
          b.length === n ? resolve(b) : reject(new Error(tr`there was no response, or the connection was closed`)),
        );
    };
    s.on('readable', look).on('close', gone).on('end', gone).on('error', gone);
    look();
  });
}

/**
 * One part of the handshake on a connection; closes the connection on failure or timeout and says which part it was.
 */
async function step(s: Socket, name: string, work: () => Promise<void>): Promise<void> {
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    s.destroy();
  }, STEP_MS);
  try {
    await work();
  } catch (e) {
    s.destroy();
    throw e instanceof LineError
      ? e
      : new LineError(tr`${name} failed: ${late ? tr`the response timed out` : (e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

const bracket = (host: string) => (isIPv6(host) ? `[${host}]` : host);

/** CONNECT of an HTTP proxy. Returns the status; after 200 the connection leads to host:port. */
export async function httpConnect(s: Socket, host: string, port: number, auth?: string): Promise<number> {
  const at = `${bracket(host)}:${port}`;
  s.write(`CONNECT ${at} HTTP/1.1\r\nHost: ${at}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`);
  let head = '';
  while (!head.endsWith('\r\n\r\n')) {
    if (head.length > 16_384) throw new Error(tr`the response is not from an HTTP proxy`);
    head += (await take(s, 1)).toString('latin1');
  }
  const status = Number(/^HTTP\/1\.\d (\d{3})/.exec(head)?.[1]);
  if (!status) throw new Error(tr`the response is not from an HTTP proxy`);
  return status;
}

const sized = (text: string) => {
  const b = Buffer.from(text);
  if (b.length > 255) throw new Error(tr`the host name, account or password is too long`);
  return Buffer.concat([Buffer.from([b.length]), b]);
};

/** The SOCKS5 handshake (RFC 1928, 1929). The target is always given as a domain for the other side to resolve. */
export async function socksConnect(
  s: Socket,
  host: string,
  port: number,
  who: { user?: string | undefined; password?: string | undefined },
): Promise<void> {
  const method = who.user === undefined ? 0 : 2;
  s.write(Buffer.from([5, 1, method]));
  const [version, chosen] = await take(s, 2);
  if (version !== 5) throw new Error(tr`the response is not from a SOCKS5 proxy`);
  if (chosen !== method)
    throw new Error(
      method ? tr`signing in with an account and password is not supported` : tr`an account and password are required`,
    );
  if (method) {
    s.write(Buffer.concat([Buffer.from([1]), sized(who.user ?? ''), sized(who.password ?? '')]));
    if ((await take(s, 2))[1] !== 0) throw new Error(tr`the account or password is wrong`);
  }
  s.write(Buffer.concat([Buffer.from([5, 1, 0, 3]), sized(host), Buffer.from([port >> 8, port & 255])]));
  const [, reply, , kind] = await take(s, 4);
  if (reply !== 0) throw new Error(tr`${host} cannot be reached (SOCKS5 error ${reply})`);
  const rest = kind === 1 ? 4 : kind === 4 ? 16 : ((await take(s, 1))[0] ?? 0);
  await take(s, rest + 2);
}

/**
 * How to connect through this line. socket is the local socket leading to the VPN proxy: the process without a network
 * card can only go out there (line-process.ts).
 */
export function dialer({ proxy, isp }: Line, socket?: string): Dial {
  const at = new URL(proxy);
  const vpn = tr`VPN proxy ${at.host}`;
  const name = isp && `ISP ${isp.host}:${isp.port}`;
  return async (host, port) => {
    const s = socket ? connect(socket) : connect(Number(at.port || 80), at.hostname.replace(/^\[|\]$/g, ''));
    s.setNoDelay(true);
    // step reports errors during the handshake; later ones are handled by whoever uses the connection.
    s.on('error', () => {});
    const first = isp ?? { host, port };
    await step(s, vpn, async () => {
      const status = await httpConnect(s, first.host, first.port);
      if (status !== 200) throw new LineError(tr`${vpn} cannot reach ${first.host} (returned ${status})`);
    });
    if (isp) await step(s, name ?? '', () => socksConnect(s, host, port, isp));
    return s;
  };
}
