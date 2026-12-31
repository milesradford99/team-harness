// Builds a snapshot (D-75): a process of its own, started by snapshots.ts, which exits as soon as the channel to it
// breaks. An ordinary user acts as root in a namespace of their own, and the whole system it sees is the one being
// installed: no files of the machine and no credentials. Outbound traffic goes through srt's proxy, which only connects
// to public domains on ports 80 and 443, the same rule as in threads (D-48, D-60).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { tr } from '../lang/index.ts';
import { addressPolicy } from './address-guard.ts';
import { mayConnect } from './ipc.ts';
import { killChildren } from './process-tree.ts';
import { AS_ROOT, type BuildRequest, type Download, FINISH, NODE, OWN } from './snapshot-scripts.ts';

const PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const PORT = 3128;

/**
 * A small piece that runs in the snapshot first: it connects a local port to the socket of the proxy outside, then runs
 * the install scripts.
 */
const RELAY = `
const net = require('node:net');
const { spawn } = require('node:child_process');
net.createServer((c) => {
  const up = net.connect('${OWN}/proxy.sock');
  c.pipe(up).pipe(c);
  for (const [a, b] of [[c, up], [up, c]]) a.on('error', () => b.destroy());
}).listen(${PORT}, '127.0.0.1', () => {
  spawn('bash', ['${OWN}/build.sh'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 1));
});`;

async function download({ url, sha256 }: Download, cache: string): Promise<string> {
  const file = join(cache, `${sha256.slice(0, 16)}.tar.gz`);
  if (existsSync(file)) return file;
  const res = await fetch(url);
  if (!res.ok) throw new Error(tr`Download failed (HTTP ${res.status}): ${url}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(body).digest('hex') !== sha256)
    throw new Error(tr`The checksum does not match: ${url}`);
  writeFileSync(`${file}.part`, body);
  renameSync(`${file}.part`, file);
  return file;
}

function must(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0)
    throw new Error(tr`Running ${cmd} failed: ${r.error?.message ?? tr`exit code ${String(r.status)}`}`);
}

async function build(o: BuildRequest) {
  const [base, node] = [await download(o.origin.base, o.cache), await download(o.origin.node, o.cache)];
  mkdirSync(o.into);
  must('unshare', [...AS_ROOT, 'tar', '-xpzf', base, '-C', o.into]);
  const own = join(o.into, OWN);
  mkdirSync(own);
  must('tar', ['-xzf', node, '-C', own, '--strip-components=2', '--wildcards', '*/bin/node']);
  writeFileSync(join(own, 'proxy.sock'), '');
  // Each part runs on its own: set, cd and exit in the team's script do not affect the platform's own finishing steps.
  const parts = { prepare: o.prepare, setup: o.script, finish: FINISH };
  for (const [name, text] of Object.entries(parts)) writeFileSync(join(own, `${name}.sh`), text);
  const run = Object.keys(parts).map((n) => `(cd /root && bash -e ${OWN}/${n}.sh)`);
  writeFileSync(join(own, 'build.sh'), ['set -e', ...run, `rm ${OWN}/*.sh`].join('\n'));

  const proxy = o.parentProxy ? { parentProxy: { http: o.parentProxy, https: o.parentProxy } } : {};
  await SandboxManager.initialize(
    {
      network: { ...addressPolicy([]), deniedDomains: [], ...proxy },
      filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
    },
    async ({ host, port }) => mayConnect(host, port),
  );
  const socket = SandboxManager.getLinuxHttpSocketPath();
  if (!socket) throw new Error(tr`The outbound proxy did not start.`);
  const token = SandboxManager.getProxyAuthToken();
  const url = `http://${token ? `srt:${token}@` : ''}127.0.0.1:${PORT}`;
  const env: Record<string, string> = {
    HOME: '/root',
    USER: 'root',
    PATH,
    LANG: 'C.UTF-8',
    DEBIAN_FRONTEND: 'noninteractive',
    TH_PATH: PATH,
    TH_UID: String(process.getuid?.()),
    TH_GID: String(process.getgid?.()),
    ...Object.fromEntries(['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].map((k) => [k, url])),
  };
  const args = [
    ...[
      '--bind',
      o.into,
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      '--perms',
      '1777',
      '--tmpfs',
      '/tmp',
      '--tmpfs',
      '/run',
    ],
    ...['--ro-bind', join(own, 'node'), NODE, '--bind', socket, `${OWN}/proxy.sock`],
    ...['--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent', '--new-session'],
    ...['--cap-add', 'ALL', '--clearenv', ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v])],
    ...[NODE, '-e', RELAY],
  ];
  const child = spawn('unshare', [...AS_ROOT, 'bwrap', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  const code = await new Promise((resolve) => child.on('exit', resolve).on('error', resolve));
  await SandboxManager.reset().catch(() => {});
  if (code !== 0) throw new Error(tr`The install script failed.`);
}

process.on('disconnect', () => process.exit(1));
process.on('exit', killChildren);
process.once('message', (o: BuildRequest) => {
  // srt would treat a proxy in the environment as upstream and no longer check for private addresses (runner.ts).
  for (const k of Object.keys(process.env)) if (/_proxy$/i.test(k)) delete process.env[k];
  build(o).then(
    () => process.exit(0),
    (e: Error) => {
      console.error(e.message);
      process.exit(1);
    },
  );
});
