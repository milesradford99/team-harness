// D-79, INV-17: official command-line programs for tools are not used when the download fails or the content is wrong.
// Unpacking and running them in the sandbox is in the scenario test cli-tools.test.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { binOf, createPrograms } from './tool-programs.ts';

it('INV-17: an unreachable URL or a checksum mismatch is explained and leaves nothing behind; a good one is downloaded once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'th-prog-'));
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    res.writeHead(req.url === '/cli' ? 200 : 404).end('程序');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sha256 = createHash('sha256').update('程序').digest('hex');
  const get = createPrograms(dir);
  try {
    await assert.rejects(get([{ url: `${url}/none`, sha256 }]), /下载 none：HTTP 404/);
    await assert.rejects(get([{ url: `${url}/cli`, sha256: 'f'.repeat(64) }]), /cli 的校验和与声明的不一致，没有使用/);
    const good = { url: `${url}/cli`, sha256 };
    assert.ok(!readdirSync(dir).includes('programs'), 'nothing left behind');
    hits = 0;
    await Promise.all([get([good]), get([good])]);
    await get([good]);
    assert.equal(hits, 1);
    assert.equal(readFileSync(join(binOf(dir, good), 'cli'), 'utf8'), '程序');
  } finally {
    server.close();
    rmSync(dir, { recursive: true });
  }
});
