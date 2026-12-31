// Starts the sending process without network (D-77, INV-16). The service only does two things here: handing it
// requests, and connecting its outgoing socket to the VPN proxy.
// It runs in a bubblewrap without a network card, where neither direct connections nor DNS have a way out; even faulty
// code can only leave through that one socket, which the kernel guarantees.
// It exits together with the service (--die-with-parent, INV-09); if it dies itself, the next request starts it again.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { language, tr } from '../lang/index.ts';
import { type Line, LineError } from './line.ts';
import {
  type ChildSetup,
  FAILED,
  type Send,
  type SendOptions,
  sender,
  TO,
  throughSocket,
  toResponse,
} from './line-send.ts';

const LANG = fileURLToPath(new URL('../lang', import.meta.url));
const CHILD = fileURLToPath(new URL('./line-child.ts', import.meta.url));
const START_MS = 15_000;

export interface OpenLine {
  send: Send;
  close(): void;
}

/**
 * Sees only its own two sockets: sockets other services leave in /run, /tmp and the data directory would pass through a
 * sandbox without network, so all of these are hidden.
 */
function boxed(dir: string, dataDir: string): string[] {
  const ca = process.env.NODE_EXTRA_CA_CERTS;
  const see = [process.execPath, dirname(CHILD), LANG, ...(ca ? [ca] : [])].flatMap((p) => ['--ro-bind-try', p, p]);
  return [
    ...['--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session'],
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'],
    ...['--tmpfs', '/run', '--tmpfs', '/tmp', '--tmpfs', dataDir],
    ...see,
    ...['--bind', dir, dir, '--chdir', '/'],
    ...[process.execPath, '--disable-warning=ExperimentalWarning', CHILD],
  ];
}

/** Those not deleted last time. The processes died with the service and only empty directories are left. */
function sweep(root: string) {
  for (const name of readdirSync(root)) {
    const pid = Number(name.split('-')[0]);
    try {
      process.kill(pid, 0);
    } catch {
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}

function start(setup: ChildSetup, dir: string, dataDir: string): Promise<ChildProcess> {
  const { NODE_EXTRA_CA_CERTS } = process.env;
  const env = { TEAM_HARNESS_LANGUAGE: language, ...(NODE_EXTRA_CA_CERTS ? { NODE_EXTRA_CA_CERTS } : {}) };
  rmSync(setup.inbox, { force: true });
  const child = spawn('bwrap', boxed(dir, dataDir), { env, stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let said = '';
    const fail = (why: string) => {
      child.kill('SIGKILL');
      reject(new Error(tr`Cannot start the isolated process of the network line: ${why}`));
    };
    const timer = setTimeout(() => fail(tr`timed out`), START_MS);
    child.stderr.on('data', (b: Buffer) => {
      said = (said + b).slice(-2000);
    });
    child.stdout.once('data', () => {
      clearTimeout(timer);
      resolve(child);
    });
    child.once('error', (e) => fail(e.message));
    child.once('exit', (code) => {
      clearTimeout(timer);
      fail(said.trim() || tr`exit code ${String(code)}`);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(setup));
  });
}

/** Returns how to send requests through this line. The process starts with the first request. */
export async function startLineProcess(o: { dataDir: string; line: Line }): Promise<OpenLine> {
  const root = join(o.dataDir, 'line');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  sweep(root);
  const dir = mkdtempSync(join(root, `${process.pid}-`));
  const setup: ChildSetup = { line: o.line, inbox: join(dir, 'in'), outbox: join(dir, 'out') };

  const at = new URL(o.line.proxy);
  const open = new Set<Socket>();
  // Only leads to the one configured address, whatever the process inside says.
  const out = createServer((inner) => {
    const vpn = connect(Number(at.port || 80), at.hostname.replace(/^\[|\]$/g, ''));
    for (const [a, b] of [
      [inner, vpn],
      [vpn, inner],
    ] as const) {
      open.add(a);
      a.setNoDelay(true);
      a.on('error', () => {});
      a.on('close', () => {
        open.delete(a);
        b.destroy();
      });
      a.pipe(b);
    }
  });
  await new Promise<void>((resolve, reject) => {
    out.once('error', reject).listen(setup.outbox, resolve);
  });

  const inbox = sender(throughSocket(setup.inbox));
  let running: Promise<ChildProcess> | undefined;
  let closed = false;
  const ready = () => {
    if (closed) throw new Error(tr`The network line is closed`);
    running ??= start(setup, dir, o.dataDir).then(
      (child) => {
        child.once('exit', () => {
          running = undefined;
        });
        return child;
      },
      (e) => {
        running = undefined;
        throw e;
      },
    );
    return running;
  };
  const send: Send = async (url, { headers, ...rest }: SendOptions = {}) => {
    await ready();
    const m = await inbox.raw('http://line/', {
      ...rest,
      headers: { ...Object.fromEntries(headers ?? []), [TO]: url },
    });
    const failed = m.headers[FAILED];
    if (!failed) return toResponse(m);
    const why = await toResponse(m).text();
    throw failed === 'line' ? new LineError(why) : new Error(why);
  };
  return {
    send,
    close() {
      closed = true;
      inbox.close();
      void running?.then((c) => c.kill('SIGKILL')).catch(() => {});
      out.close();
      for (const s of open) s.destroy();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
