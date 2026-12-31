// Sending files into the virtual machine (D-122), with a stand-in for Lima that runs the command here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { it } from 'node:test';
import { piped } from './files.ts';
import { Vm } from './vm.ts';

it('a transfer succeeds when the command does, even if it leaves the end unread; a cut archive, a failed command and an unreadable source fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'th-files-'));
  try {
    const limactl = join(dir, 'limactl');
    writeFileSync(limactl, '#!/bin/sh\nshift 8\nexec "$@"\n', { mode: 0o755 });
    writeFileSync(join(dir, 'data'), 'x'.repeat(100_000));
    const vm = new Vm({ limactl, home: dir });
    const archive = execFileSync('tar', ['-cf', '-', '-C', dir, 'data']);
    const send = (command: string[], ...parts: Buffer[]) => piped(vm, command, Readable.from(parts));
    const list = ['tar', '-tf', '-'];
    // More than a pipe holds, so tar is always gone before the end.
    await send(list, archive, Buffer.alloc(4 * 2 ** 20));
    await assert.rejects(send(list, archive.subarray(0, 50_000)), /tar:/);
    await assert.rejects(send(['sh', '-c', 'echo no room >&2; exit 1'], archive), /no room/);
    const broken = Readable.from(
      (async function* () {
        yield archive;
        throw Object.assign(new Error('cannot read'), { code: 'EIO' });
      })(),
    );
    await assert.rejects(piped(vm, ['cat'], broken), /cannot read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
