// The process that looks after Chrome (D-93, INV-21). Whichever of the service and the admin console needs it first
// starts it, and both share it. It exits when nobody uses it; logins stay on disk. It only listens on this machine.
// Opening tabs and viewing the picture need a secret, which is in the data directory where the sandbox cannot read it;
// a single call only gets the one-time address of its own tab.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { tr } from '../lang/index.ts';
import { CHROME_FLAGS_REV, launchChrome } from './browser-chrome.ts';
import { knows } from './browser-rules.ts';
import { type TabRequest, Tabs } from './browser-tabs.ts';

/**
 * One task often makes several queries in a row, and a restart takes a second or two. Left idle it uses a few hundred
 * MB of memory, so it closes after ten minutes.
 */
const IDLE_MS = Number(process.env.TH_BROWSER_IDLE_MS) || 10 * 60_000;
const TICK_MS = 1000;

export interface KeeperAt {
  port: number;
  secret: string;
  /** The Chrome in use; a new version means a restart. */
  file: string;
  /** The proxy in use; a change of network line means a restart. */
  proxy?: string;
  /** Revision of the options; it restarts when they change. */
  flags?: number;
}

const [home = '', file = '', proxy = ''] = process.argv.slice(2);
if (!process.send) {
  console.error(tr`The browser process can only be started by Team Harness.`);
  process.exit(2);
}
const record = join(home, 'at.json');
const secret = randomBytes(32).toString('base64url');
const profile = join(home, 'profile');
mkdirSync(profile, { recursive: true, mode: 0o700 });
const chrome = launchChrome(file, profile, proxy);
const tabs = new Tabs(chrome);

const mine = () => {
  try {
    return readFileSync(record, 'utf8').includes(secret);
  } catch {
    return false;
  }
};
const leave = (code: number) => {
  if (mine()) rmSync(record, { force: true });
  process.exit(code);
};
let ready = false;
// If it exits before it is ready, the catch below gives the reason.
chrome.onExit(() => ready && leave(1));
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(s, () => chrome.close());

type Body = { id: string; steps: Parameters<Tabs['input']>[1] } & TabRequest;
const DO: Record<string, (b: Body) => unknown> = {
  ping: () => ({}),
  open: async (b) => ({ id: await tabs.open(b) }),
  shot: async (b) => ({ jpeg: await tabs.shot(b.id), moved: tabs.moved(b.id) }),
  input: (b) => tabs.input(b.id, b.steps),
  close: (b) => tabs.close(b.id),
  forget: (b) => tabs.forget(b.hosts),
  stop: () => chrome.close(),
};

const server = createServer(async (req, res) => {
  const act = DO[(req.url ?? '').slice(1)];
  if (req.method !== 'POST' || !knows(req.headers.authorization, secret) || !act) return res.writeHead(404).end();
  try {
    let text = '';
    for await (const c of req.setEncoding('utf8')) text += c;
    res.end(JSON.stringify((await act(JSON.parse(text) as Body)) ?? {}));
  } catch (e) {
    res.writeHead(500).end((e as Error).message);
  }
});

const sockets = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const id = /^\/tab\/([\w-]+)$/.exec(req.url ?? '')?.[1] ?? '';
  if (!tabs.canLink(id)) return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  sockets.handleUpgrade(req, socket, head, (ws) => tabs.link(id, ws));
});

/** Tells the process that started it whether it worked; after that they are independent. */
const said = (m: { failed?: string }) =>
  new Promise<void>((done) => {
    process.send?.(m, () => {
      process.disconnect?.();
      done();
    });
  });

try {
  await tabs.start();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at: KeeperAt = {
    port: (server.address() as AddressInfo).port,
    secret,
    file,
    flags: CHROME_FLAGS_REV,
    ...(proxy ? { proxy } : {}),
  };
  writeFileSync(`${record}.new`, JSON.stringify(at), { mode: 0o600 });
  renameSync(`${record}.new`, record);
  ready = true;
  let used = Date.now();
  setInterval(() => {
    tabs.tidy();
    if (tabs.size) used = Date.now();
    // The record is gone or belongs to another one: the data directory was deleted or another keeper was started, so
    // nobody will come back to this one.
    if (Date.now() - used > IDLE_MS || !mine()) chrome.close();
  }, TICK_MS);
  await said({});
} catch (e) {
  await said({ failed: (e as Error).message });
  leave(1);
}
