// Unpacks zip files (D-79): the Amazon cloud's command line and Python packages come in this format, and the machine
// may not have unzip. The checksum of an archive is verified before unpacking; paths in it still must not lead outside.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { tr } from '../lang/index.ts';

const [END, ENTRY] = [0x06054b50, 0x02014b50];

/** The position of the file table is at the end, possibly followed by a comment. */
function tableOf(zip: Buffer): { at: number; count: number } {
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === END) return { at: zip.readUInt32LE(at + 16), count: zip.readUInt16LE(at + 10) };
  }
  throw new Error(tr`Not a valid zip file`);
}

export function unzip(zip: Buffer, into: string) {
  let { at, count } = tableOf(zip);
  for (; count > 0; count--) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error(tr`The directory of the zip file is damaged`);
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)];
    const [nameSize, extra, comment] = [28, 30, 32].map((n) => zip.readUInt16LE(at + n)) as [number, number, number];
    const [mode, start] = [zip.readUInt32LE(at + 38) >>> 16, zip.readUInt32LE(at + 42)];
    const name = zip.toString('utf8', at + 46, at + 46 + nameSize);
    at += 46 + nameSize + extra + comment;
    if (name.endsWith('/')) continue;
    const parts = name.split('/');
    // The content of a link is a path that may point outside; none of the packages to be installed contain any.
    if (name.includes('\\') || parts.some((p) => !p || p === '.' || p === '..') || (mode & 0o170000) === 0o120000)
      throw new Error(tr`${name} in the zip file cannot be used`);
    // Each file has a header of its own before it, where the lengths of the name and extra fields may differ from those
    // in the directory.
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const data = zip.subarray(from, from + size);
    if (method !== 0 && method !== 8)
      throw new Error(tr`${name} in the zip file uses an unsupported compression method`);
    const file = join(into, ...parts);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, method ? inflateRawSync(data) : data, { mode: mode & 0o100 ? 0o755 : 0o644 });
  }
}
