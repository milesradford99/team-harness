// A small system for scenario tests: picks a few programs and their libraries from this machine, packs them in the same
// format as the Ubuntu base image and puts the archive in the brain's download cache.
// This tests building and layering without a network or waiting for apt; maintainers run the real Ubuntu by hand.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { SNAPSHOT_ORIGIN } from '../../src/executor/index.ts';
import { claudeProgram } from './agents.ts';

const PROGRAMS =
  'bash sh cat ls rm mv cp mkdir touch chmod chown grep sed env id printf head tail sleep wc tr readlink dirname basename uname ps curl git git-upload-pack socat unshare mount umount'.split(
    ' ',
  );

/** Appended to the snapshot's own Node, which does not affect running it, to tell it from the one on the machine. */
export const NODE_MARK = 'snapshot-node';

/** The two finished archives. They are the same throughout one test process and packed only once. */
let packed: { file: string; sha256: string | undefined }[] | undefined;

/** scratch is an empty directory that can be deleted only after the test file has finished. */
export function seedTinyLinux(dataDir: string, scratch: string) {
  packed ??= pack(scratch);
  mkdirSync(join(dataDir, 'env'), { recursive: true });
  // Only read, never changed, so hard links are used instead of more copies.
  for (const { file, sha256 } of packed) linkSync(file, join(dataDir, 'env', `${sha256?.slice(0, 16)}.tar.gz`));
}

function pack(scratch: string) {
  // The intermediate files take hundreds of MB and the sandbox does not need them: keep them in memory and delete them
  // after packing.
  const work = mkdtempSync(join(existsSync('/dev/shm') ? '/dev/shm' : scratch, 'th-tiny-'));
  const root = join(work, 'linux');
  for (const d of [
    'usr/bin',
    'usr/local/bin',
    'etc',
    'var',
    'opt',
    'root',
    'srv',
    'home',
    'proc',
    'dev',
    'sys',
    'tmp',
    'run',
  ])
    mkdirSync(join(root, d), { recursive: true });
  for (const [link, to] of Object.entries({ bin: 'usr/bin', lib: 'usr/lib', lib64: 'usr/lib64', sbin: 'usr/bin' })) {
    mkdirSync(join(root, to), { recursive: true });
    symlinkSync(to, join(root, link));
  }
  // On some systems ls, cat and others are one program of over ten MB: copying it for each would take two hundred MB
  // more per set.
  const seen = new Map<string, string>();
  const put = (from: string, to = from) => {
    const at = join(root, to.replace(/^\/(bin|lib|lib64)\//, '/usr/$1/'));
    if (existsSync(at)) return;
    mkdirSync(dirname(at), { recursive: true });
    const { dev, ino } = statSync(from);
    const same = seen.get(`${dev}:${ino}`);
    if (same) return linkSync(same, at);
    copyFileSync(from, at);
    seen.set(`${dev}:${ino}`, at);
  };
  const libs = (file: string) => {
    const out = execFileSync('sh', ['-c', 'ldd "$1" 2>/dev/null || true', 'sh', file], { encoding: 'utf8' });
    for (const [lib] of out.matchAll(/\/\S+\.so\S*/g)) put(lib);
  };
  const add = (name: string, ...from: string[]) => {
    const dirs = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
    const file = from.flatMap((p) => dirs.map((d) => join(d, p))).find((f) => existsSync(f));
    if (!file) throw new Error(`this machine has no ${name}`);
    put(file, `/usr/bin/${name}`);
    libs(file);
  };
  for (const p of PROGRAMS) add(p, p);
  // Taking out a repository also gets the latest from its remote.
  const https = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-remote-https');
  put(https);
  libs(https);
  // Always there on Ubuntu 24.04; newer systems no longer install it separately, but busybox has it too.
  add('pivot_root', 'pivot_root', 'busybox');
  for (const file of [process.execPath, claudeProgram()]) libs(file);
  // The apt-get the platform runs is replaced by one that does nothing.
  writeFileSync(join(root, 'usr/bin/apt-get'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(root, 'etc/passwd'), 'root:x:0:0::/root:/bin/bash\n');
  writeFileSync(join(root, 'etc/group'), 'root:x:0:\n');
  const node = join(work, 'node');
  mkdirSync(join(node, 'node-v0/bin'), { recursive: true });
  copyFileSync(process.execPath, join(node, 'node-v0/bin/node'));
  appendFileSync(join(node, 'node-v0/bin/node'), NODE_MARK);
  // The default compression level takes seconds and used a fifth of the whole test run's CPU; size does not matter
  // here.
  const tar = ['--owner=0', '--group=0', '--use-compress-program', 'gzip -1'];
  const files = (
    [
      [root, '.', SNAPSHOT_ORIGIN?.base.sha256],
      [node, 'node-v0', SNAPSHOT_ORIGIN?.node.sha256],
    ] as const
  ).map(([from, what, sha256]) => {
    const file = join(scratch, `${what === '.' ? 'base' : 'node'}.tar.gz`);
    execFileSync('tar', [...tar, '-cf', file, '-C', from, what]);
    return { file, sha256 };
  });
  rmSync(work, { recursive: true, force: true });
  return files;
}
