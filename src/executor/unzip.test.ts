// Parsing zip files (D-79): some official command-line programs come in this format. Content must be exact, and paths
// inside must not escape (INV-17).
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { unzip } from './unzip.ts';

const dir = mkdtempSync(join(tmpdir(), 'unzip-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Writes a zip by the format: the header before each file has an extra field that the directory does not, as in real
 * archives.
 */
function zip(files: { name: string; data: string; mode?: number; store?: boolean }[], comment = '') {
  const [body, table]: [Buffer[], Buffer[]] = [[], []];
  let at = 0;
  for (const { name, data, mode = 0o100644, store } of files) {
    const raw = Buffer.from(data);
    const packed = store ? raw : deflateRawSync(raw);
    const [n, extra] = [Buffer.from(name), Buffer.alloc(8)];
    const same = Buffer.alloc(22);
    same.writeUInt16LE(store ? 0 : 8, 4);
    same.writeUInt32LE(crc32(raw), 10);
    same.writeUInt32LE(packed.length, 14);
    same.writeUInt32LE(raw.length, 18);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), same, Buffer.alloc(4)]);
    local.writeUInt16LE(n.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const entry = Buffer.concat([Buffer.from('PK\x01\x02\x14\x03'), same, Buffer.alloc(18)]);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    body.push(local, n, extra, packed);
    table.push(entry, n);
    at += local.length + n.length + extra.length + packed.length;
  }
  const end = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18), Buffer.from(comment)]);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, ...table, end]);
}

it('content and the executable bit are right, and a trailing comment is handled', () => {
  const long = '日志\n'.repeat(5000);
  const files = [
    { name: 'aws/', data: '', store: true },
    { name: 'aws/dist/aws', data: '#!/bin/sh\n', mode: 0o100755 },
    { name: 'aws/dist/说明.txt', data: long },
    { name: 'plain', data: 'x', store: true },
  ];
  unzip(zip(files, '一段注释'), join(dir, 'ok'));
  assert.equal(readFileSync(join(dir, 'ok/aws/dist/说明.txt'), 'utf8'), long);
  assert.equal(readFileSync(join(dir, 'ok/plain'), 'utf8'), 'x');
  assert.equal(statSync(join(dir, 'ok/aws/dist/aws')).mode & 0o777, 0o755);
  assert.equal(statSync(join(dir, 'ok/plain')).mode & 0o111, 0);
});

it('INV-17: paths that point outside, links and damaged archives are not used', () => {
  const link = { name: 'a', data: '/etc/passwd', mode: 0o120777 };
  const bad = ['../out', 'a/../../out', '/out', 'a//b', 'a\\..\\out'].map((name) => ({ name, data: 'x' }));
  for (const f of [...bad, link]) assert.throws(() => unzip(zip([f]), join(dir, 'bad/in')), /无法使用/, f.name);
  assert.throws(() => unzip(Buffer.from('<html>'.repeat(10)), join(dir, 'bad/in')), /不是有效的 zip/);
  assert.deepEqual(readdirSync(dir), ['ok']);
});
