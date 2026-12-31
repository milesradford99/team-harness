// Installs source code as a version and makes it the current one. install.sh uses this through scripts/install.ts,
// before dependencies are installed, so it only uses what Node itself provides.
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { exec } from './exec.ts';
import { serviceUses } from './service.ts';
import { commitOf, idOf, rememberSource } from './source.ts';
import { type Version, Versions } from './versions.ts';

/** Where install.sh puts the Node.js it downloads. */
const OWN_NODE = join(homedir(), '.local/share/team-harness/node');
const SKIP = new Set(['.git', 'node_modules', 'dist', '.th-data']);

/** The command goes into bin and finds the program through current, so it does not change when switching versions. */
function link(prefix: string, root: string) {
  const bin = join(prefix, 'bin');
  mkdirSync(bin, { recursive: true });
  const file = join(bin, 'team-harness');
  rmSync(file, { force: true });
  if (dirname(dirname(process.execPath)) !== OWN_NODE) {
    symlinkSync(join(relative(bin, root), 'current/dist/brain/cli.js'), file);
    return;
  }
  // The Node.js downloaded by install.sh is in use: it is not in the user's PATH, so the command brings it along.
  const cli = join(root, 'current/dist/brain/cli.js');
  const [, flags = ''] = /^#!\/usr\/bin\/env -S node (.*)$/m.exec(readFileSync(cli, 'utf8')) ?? [];
  const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  const lines = [
    '#!/bin/sh',
    `export PATH=${quote(dirname(process.execPath))}:"$PATH"`,
    `exec node ${flags} ${quote(cli)} "$@"`,
  ];
  writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o755 });
}

/**
 * Deletes an installation: all its versions, the command that leads to it and the Node.js install.sh downloaded for it.
 * A command of the same name that leads elsewhere stays.
 */
export function removeInstalled(root: string) {
  const file = join(dirname(dirname(root)), 'bin/team-harness');
  const kind = lstatSync(file, { throwIfNoEntry: false });
  const text = kind?.isFile() ? readFileSync(file, 'utf8') : '';
  const cli = kind?.isSymbolicLink() ? file : /'([^']+\/current\/dist\/brain\/cli\.js)'/.exec(text)?.[1];
  if (cli && existsSync(cli) && realpathSync(cli).startsWith(`${realpathSync(root)}/`)) {
    rmSync(file);
    if (text.includes(`'${join(OWN_NODE, 'bin')}'`)) rmSync(OWN_NODE, { recursive: true, force: true });
  }
  rmSync(root, { recursive: true, force: true });
}

/**
 * Returns the installed version. A commit installed before is used directly; with uncommitted changes, it always counts
 * as new.
 */
export async function installFrom(tree: string, prefix: string): Promise<Version> {
  const versions = new Versions(join(prefix, 'lib/team-harness'));
  const release = versions.lock();
  try {
    const { version } = JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8')) as { version: string };
    const now = await commitOf(tree);
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    const id = now ? idOf(version, now.commit) + (now.dirty ? `-local.${stamp}` : '') : `${version}-local.${stamp}`;
    if (!versions.find(id)) {
      rmSync(versions.staging, { recursive: true, force: true });
      cpSync(tree, versions.staging, { recursive: true, filter: (from) => !SKIP.has(relative(tree, from)) });
      const { commit, subject, at } = now ?? {};
      await versions.add({ id, version, ...(now ? { commit, subject, at } : {}) } as Version);
    }
    await rememberSource(versions.source, tree);
    // What people install themselves is for regular use, even if they tried the same commit earlier.
    versions.label(id);
    versions.use(id);
    // Earlier installations put it into npm's global directory.
    if (existsSync(join(prefix, 'lib/node_modules/team-harness'))) {
      await exec('npm', ['uninstall', '-g', '--prefix', prefix, 'team-harness']);
    }
    link(prefix, versions.root);
    versions.prune(serviceUses);
    return versions.current as Version;
  } finally {
    release();
  }
}
