// INV-09: unit tests for the single-writer lock on a thread. The normal path (start time recorded on Linux) is covered
// by the scenario test turn-lifecycle; this covers only the fallback on other systems:
// without a start time in the lock file, whether the pid is alive decides, and a live process must not lose its lock.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TopicLocks } from './lock.ts';

function withLocks(fn: (dir: string, locks: TopicLocks) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'th-lock-'));
  try {
    fn(dir, new TopicLocks(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('INV-09: without a start time in the lock file, a live holder keeps the lock', () => {
  withLocks((dir, locks) => {
    // The parent process is certainly alive and is not this process.
    writeFileSync(join(dir, 't.lock'), JSON.stringify({ pid: process.ppid, start: '' }));
    assert.deepEqual(locks.acquire('t'), { ok: false, holder: process.ppid });
  });
});

test('INV-09: without a start time in the lock file, a dead holder loses the lock', () => {
  withLocks((dir, locks) => {
    // Above the Linux pid limit (2^22), so it cannot exist.
    writeFileSync(join(dir, 't.lock'), JSON.stringify({ pid: 4_194_305, start: '' }));
    assert.deepEqual(locks.acquire('t'), { ok: true });
  });
});
