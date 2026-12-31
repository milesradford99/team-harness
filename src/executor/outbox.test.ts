// D-74, INV-01: which files placed in out/ are sent. Really sending to Feishu is in the scenario test
// send-files.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { sessionFiles } from './outbox.ts';
import type { SessionPaths } from './session-dir.ts';

it('sends only new files, and again after a change; ignores hidden ones; folders, empty files and links get a reason, once', () => {
  const root = mkdtempSync(join(tmpdir(), 'th-out-'));
  const outbox = join(root, 'out');
  const paths = { root, outbox, sent: join(root, 'sent.json') } as SessionPaths;
  const files = sessionFiles(() => paths);
  const take = () =>
    [...files.outgoing('s')].map((f) => {
      files.settle('s', f);
      return `${f.name}：${'problem' in f ? f.problem : f.data}`;
    });
  try {
    assert.deepEqual(take(), [], 'the directory does not exist yet');
    mkdirSync(join(outbox, 'dir'), { recursive: true });
    for (const [name, text] of Object.entries({ 'a.txt': '一', '.b': '二', empty: '' }))
      writeFileSync(join(outbox, name), text);
    writeFileSync(join(root, 'secret'), '主目录里的');
    symlinkSync(join(root, 'secret'), join(outbox, 'link'));
    assert.deepEqual(take(), ['a.txt：一', 'dir：文件夹需要先打包', 'empty：文件是空的', 'link：不是普通文件']);
    assert.deepEqual(take(), [], 'handled ones are not repeated');
    writeFileSync(join(outbox, 'a.txt'), '改了');
    assert.deepEqual(take(), ['a.txt：改了']);
  } finally {
    rmSync(root, { recursive: true });
  }
});
