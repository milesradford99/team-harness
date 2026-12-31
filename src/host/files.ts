// Commands that read or write files of this computer, which the virtual machine cannot see (D-122): the files are sent
// through the command's own input and output, in a directory that exists only as long.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { tr } from '../lang/index.ts';
import type { Vm } from './vm.ts';

/** Runs a command in the virtual machine as the service and shows what it says. */
export type Pass = (words: string[]) => Promise<number>;

const LONG_MS = 60 * 60_000;

export async function within<T>(vm: Vm, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = `/home/team-harness/.transfer-${randomBytes(6).toString('hex')}`;
  await vm.service(['mkdir', '-m', '700', dir]);
  try {
    return await work(dir);
  } finally {
    await vm.service(['rm', '-rf', dir]).catch(() => {});
  }
}

/** The other side has closed the pipe without reading everything. */
const UNREAD = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'EPIPE', 'ECONNRESET']);

export async function piped(vm: Vm, command: string[], from?: NodeJS.ReadableStream, to?: NodeJS.WritableStream) {
  const child = vm.spawn(vm.asService(command));
  if (!child.stdin || !child.stdout) throw new Error('no pipes');
  let said = '';
  child.stderr?.on('data', (b) => {
    said = (said + b).slice(-2000);
  });
  const over = new Promise<number | null>((done, failed) => child.once('error', failed).once('close', done));
  if (from) child.stdout.resume();
  else child.stdin.end();
  // If the command fails, that is the reason to show, not the broken pipe.
  const moved = (from ? pipeline(from, child.stdin) : pipeline(child.stdout, to as NodeJS.WritableStream)).catch(
    (e: Error) => e,
  );
  if (await over) throw new Error(said.trim() || tr`The transfer did not finish.`);
  const failed = await moved;
  // tar stops reading at the end of the archive and leaves the padding after it. A command that succeeded has all it
  // needs, and errors in reading the source have other codes.
  if (failed && !(from && UNREAD.has((failed as NodeJS.ErrnoException).code ?? ''))) throw failed;
}

async function backup(vm: Vm, [to, ...rest]: string[], say: (text: string) => void): Promise<number> {
  const dir = resolve(to as string);
  // The same check as inside: a disk that is not connected should not end up as a new directory.
  if (!existsSync(dir)) throw new Error(tr`The directory ${dir} does not exist.`);
  return within(vm, async (tmp) => {
    const said = await vm.service(['team-harness', 'backup', tmp, ...rest], { ms: LONG_MS });
    const name = (await vm.service(['ls', tmp])).trim();
    if (!/^[\w.-]+$/.test(name)) throw new Error(tr`The backup was not found in the virtual machine.`);
    const file = join(dir, name);
    try {
      await piped(vm, ['cat', `${tmp}/${name}`], undefined, createWriteStream(`${file}.part`, { mode: 0o600 }));
      renameSync(`${file}.part`, file);
    } finally {
      rmSync(`${file}.part`, { force: true });
    }
    say(said.replace(`${tmp}/${name}`, file).trim());
    return 0;
  });
}

async function restore(vm: Vm, [from, ...rest]: string[], pass: Pass): Promise<number> {
  const file = resolve(from as string);
  if (!existsSync(file)) throw new Error(tr`The file ${file} does not exist.`);
  return within(vm, async (tmp) => {
    await piped(vm, ['tee', `${tmp}/backup.tar.gz`], createReadStream(file));
    return pass(['restore', `${tmp}/backup.tar.gz`, ...rest]);
  });
}

async function tool(vm: Vm, verb: string, [from, ...rest]: string[], pass: Pass): Promise<number> {
  const dir = resolve(from as string);
  // The name of the directory becomes the name of the tool.
  const name = basename(dir);
  if (!/^[\w.-]+$/.test(name)) throw new Error(tr`The name of the directory may only have letters, digits, - and _.`);
  return within(vm, async (tmp) => {
    const tar = spawn('tar', ['-cf', '-', '-C', dirname(dir), name], { stdio: ['ignore', 'pipe', 'inherit'] });
    await piped(vm, ['tar', '-xf', '-', '-C', tmp], tar.stdout);
    return pass(['tool', verb, `${tmp}/${name}`, ...rest]);
  });
}

/** undefined if this command needs no files of this computer. */
export function withFiles(
  vm: Vm,
  words: string[],
  pass: Pass,
  say: (text: string) => void,
): Promise<number> | undefined {
  const [first, ...rest] = words;
  const given = rest[0] && !rest[0].startsWith('-');
  if (first === 'backup' && given) return backup(vm, rest, say);
  if (first === 'restore' && given) return restore(vm, rest, pass);
  const [verb = '', at] = rest;
  if (first === 'tool' && at && existsSync(at) && statSync(at).isDirectory())
    return tool(vm, verb, rest.slice(1), pass);
  return undefined;
}
