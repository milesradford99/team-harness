// How the command talks to the program that stays running: a socket only this account can use, one line each way. It
// also makes sure that only one of them runs.
import { createHash } from 'node:crypto';
import { chmodSync, rmSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { ROOT } from './home.ts';
import { lines, type Open } from './protocol.ts';

export interface Status {
  version: string | undefined;
  /** The state of the virtual machine as Lima names it. */
  vm: string | undefined;
  /** Whether the service in it answers. */
  service: boolean;
  ports: (Open & { error?: string })[];
  /** What the virtual machine occupies on this computer, in bytes. */
  memory?: number;
  problem?: string;
}

export type Asked = 'status' | 'stop' | 'switch';

const place = (root: string) =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\team-harness-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`
    : join(root, 'control.sock');

/** undefined if it is not running. */
export function ask(what: Asked, root = ROOT, ms = 120_000): Promise<Status | undefined> {
  return new Promise((resolve) => {
    const socket = connect(place(root), () => socket.write(`${what}\n`));
    const end = (s?: Status) => {
      socket.destroy();
      resolve(s);
    };
    socket.setTimeout(ms, end);
    socket.on('error', () => end());
    socket.on('close', () => end());
    socket.on(
      'data',
      lines((text) => end(JSON.parse(text) as Status), end),
    );
  });
}

/**
 * As long as this process runs, the virtual machine is not restarted to give memory back: someone is using a command in
 * it. Does nothing if the program is not running, because then nobody would restart it.
 */
export function hold(root = ROOT) {
  const socket = connect(place(root), () => socket.write('hold\n'));
  socket.on('error', () => {});
  socket.unref();
}

/** Returns nothing if another one is running already. held: how many commands are in use, whenever that changes. */
export async function answer(
  reply: Record<Asked, () => Promise<Status>>,
  held: (n: number) => void,
  root = ROOT,
): Promise<Server | undefined> {
  if (await ask('status', root, 5000)) return undefined;
  if (process.platform !== 'win32') rmSync(place(root), { force: true });
  const holding = new Set<Socket>();
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.on(
      'data',
      lines(
        async (text) => {
          if (text === 'hold') {
            held(holding.add(socket).size);
            socket.on('close', () => holding.delete(socket) && held(holding.size));
            return;
          }
          const s = await (text === 'stop' || text === 'switch' ? reply[text]() : reply.status());
          socket.end(`${JSON.stringify(s)}\n`);
        },
        () => socket.destroy(),
        100,
      ),
    );
  });
  await new Promise<void>((done, failed) => server.once('error', failed).listen(place(root), done));
  if (process.platform !== 'win32') chmodSync(place(root), 0o600);
  return server;
}
