// The main program of the agent and the program for controlling the screen: downloaded with fixed versions and
// checksums (pins.ts), and not again once installed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { ComputerPlace } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { PLATFORM, ROOT } from './home.ts';
import { CLAUDE_VERSION, claudePin, DRIVER_VERSION, driverPin, type Pin } from './pins.ts';

const TOOLS = join(ROOT, 'tools');
const EXE = process.platform === 'win32' ? '.exe' : '';

async function download(what: string, { urls, integrity }: Pin): Promise<Buffer> {
  const [algorithm = '', want] = integrity.split(/-(.*)/s);
  let why = '';
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length'));
      const parts: Uint8Array[] = [];
      let [have, shown] = [0, -1];
      for await (const p of res.body) {
        parts.push(p);
        have += p.length;
        const percent = total ? Math.floor((have / total) * 10) * 10 : 0;
        if (percent !== shown) process.stdout.write(tr`\rDownloading ${what}: ${percent}%`);
        shown = percent;
      }
      process.stdout.write('\n');
      const all = Buffer.concat(parts);
      if (createHash(algorithm).update(all).digest('base64') === want) return all;
      why = tr`the content did not match its checksum`;
    } catch (e) {
      why = ((e as Error).cause as Error | undefined)?.message ?? (e as Error).message;
    }
  }
  throw new Error(tr`Cannot download ${what}: ${why}`);
}

/**
 * Python packages are zip files, and not every system comes with a program for unpacking them; only takes the few files
 * below bin/. The checksum was already verified.
 */
function* binaries(zip: Buffer): Generator<[name: string, data: Buffer]> {
  const end = zip.lastIndexOf(Buffer.from('504b0506', 'hex'));
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [method, size, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 42)];
    const [name, extra, comment] = [28, 30, 32].map((o) => zip.readUInt16LE(at + o)) as [number, number, number];
    const file = /^cua_driver\/bin\/([\w.-]+)$/.exec(zip.toString('utf8', at + 46, at + 46 + name))?.[1];
    at += 46 + name + extra + comment;
    if (!file) continue;
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const data = zip.subarray(from, from + size);
    yield [file, method ? inflateRawSync(data) : data];
  }
}

/**
 * Installs into tools/<name> and returns the path of the main program. Only gets its real name once complete, and older
 * versions of the same thing are deleted.
 */
async function installed(name: string, version: string, program: string, fill: (dir: string) => Promise<void>) {
  const dir = join(TOOLS, `${name}-${version}`);
  const path = join(dir, program + EXE);
  if (existsSync(path)) return path;
  const part = `${dir}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  await fill(part);
  chmodSync(join(part, program + EXE), 0o755);
  for (const d of readdirSync(TOOLS))
    if (d.startsWith(`${name}-`) && !d.endsWith('.part')) rmSync(join(TOOLS, d), { recursive: true, force: true });
  renameSync(part, dir);
  return path;
}

export const installClaude = () =>
  installed('claude', CLAUDE_VERSION, 'claude', async (dir) => {
    const file = join(dir, 'package.tgz');
    writeFileSync(file, await download(tr`the agent`, claudePin(PLATFORM)));
    // macOS, Linux and Windows since 10 all come with tar.
    execFileSync('tar', ['-xzf', 'package.tgz', '--strip-components=1'], { cwd: dir });
    rmSync(file);
  });

/** Reports no usage data and does not update itself. */
export const DRIVER_ENV = {
  DO_NOT_TRACK: '1',
  CUA_TELEMETRY_ENABLED: 'false',
  CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
  CUA_DRIVER_RS_UPDATE_CHECK: 'false',
};

/**
 * The program for controlling the screen. If it cannot be installed, the agent can still run commands and read and
 * write files.
 */
export async function installDriver(): Promise<ComputerPlace['driver']> {
  const command = await installed('cua-driver', DRIVER_VERSION, 'cua-driver', async (dir) => {
    for (const [name, data] of binaries(await download(tr`the screen control component`, driverPin(PLATFORM)))) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), data, { mode: 0o755 });
    }
  });
  // Without --direct it starts another app on macOS to do the work, and the system permissions would have to go to that
  // app; with it they follow the terminal that started it.
  // Uses its default combined tools: all 66 tools need about 60,000 tokens for their descriptions alone, which every
  // request would carry.
  const args = process.platform === 'darwin' ? ['mcp', '--direct'] : ['mcp'];
  return { command, args };
}
