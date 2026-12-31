// Builds the installers for Mac and Windows (D-125): node scripts/package.ts <mac|windows> <directory>. The one for a
// Mac needs a Mac, the one for Windows needs Inno Setup; .github/workflows/package.yml runs both.
//
// A package only brings what the computer lacks to run the same install.sh or install.ps1 as from a clone: this commit
// as a small clone, so that the service knows its version and where updates come from, and Node.js.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HERE = join(ROOT, 'scripts/package');
const { version, repository } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const FROM: string = repository.url.replace(/^git\+|\.git$/g, '');
const ID = 'com.team-harness.installer';

const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });

/** The Node.js of nodejs.org for a platform such as darwin-arm64: the same line as in install.sh, only the program. */
async function node(platform: string, to: string) {
  const line = /^NODE_LINE="(.*)"$/m.exec(readFileSync(join(ROOT, 'install.sh'), 'utf8'))?.[1];
  const base = `https://nodejs.org/dist/latest-${line}.x`;
  const get = async (file: string) => {
    const r = await fetch(`${base}/${file}`);
    if (!r.ok) throw new Error(`${base}/${file}: ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const windows = platform.startsWith('win');
  const sums = (await get('SHASUMS256.txt')).toString();
  const wanted = new RegExp(`^([0-9a-f]{64})  (node-v[\\d.]+-${platform})\\.${windows ? 'zip' : 'tar\\.gz'}$`, 'm');
  const [row, sum, name] = wanted.exec(sums) ?? [];
  if (!row || !name) throw new Error(`no Node.js for ${platform}`);
  const file = row.slice(66);
  const content = await get(file);
  if (createHash('sha256').update(content).digest('hex') !== sum) throw new Error(`${file}: wrong checksum`);
  const dir = mkdtempSync(join(tmpdir(), 'th-node-'));
  writeFileSync(join(dir, file), content);
  // Only the tar of Windows reads zip files; that of Git comes first in some shells.
  const tar = windows ? join(process.env.SystemRoot ?? '', 'System32/tar.exe') : 'tar';
  run(tar, '-xf', join(dir, file), '-C', dir);
  const program = windows ? 'node.exe' : 'bin/node';
  mkdirSync(join(to, 'bin'), { recursive: true });
  for (const f of [program, 'LICENSE']) cpSync(join(dir, name, f), join(to, f));
  if (windows) rmSync(join(to, 'bin'), { recursive: true });
  rmSync(dir, { recursive: true, force: true });
}

/** This commit, without what is not committed and without the credentials a clone on a build machine has. */
export function source(to: string) {
  run('git', '-c', 'advice.detachedHead=false', 'clone', '-q', '--template=', '--depth=1', `file://${ROOT}`, to);
  run('git', '-C', to, 'remote', 'set-url', 'origin', `${FROM}.git`);
}

async function payload(platform: string, to: string) {
  mkdirSync(to, { recursive: true });
  source(join(to, 'source'));
  writeFileSync(join(to, 'from'), `${FROM}\n`);
  await node(platform, join(to, 'node'));
}

async function mac(arch: 'arm64' | 'x64', out: string, work: string) {
  const files = join(work, 'files');
  await payload(`darwin-${arch}`, files);
  cpSync(join(HERE, 'mac/setup.command'), join(files, 'setup.command'));
  cpSync(join(HERE, 'mac/app'), join(files, 'app'), { recursive: true });
  for (const f of ['setup.command', 'app/Contents/MacOS/team-harness']) chmodSync(join(files, f), 0o755);
  chmodSync(join(HERE, 'mac/scripts/postinstall'), 0o755);
  const place = ['--install-location', '/Library/Application Support/Team Harness'];
  const about = ['--identifier', ID, '--version', version, '--scripts', join(HERE, 'mac/scripts')];
  run('pkgbuild', '--root', files, ...place, ...about, join(work, 'files.pkg'));
  const text = readFileSync(join(HERE, 'mac/distribution.xml'), 'utf8')
    .replaceAll('@ID@', ID)
    .replaceAll('@INTEL@', String(arch === 'x64'));
  writeFileSync(join(work, 'distribution.xml'), text);
  const to = join(out, `Team-Harness-${version}-mac-${arch === 'x64' ? 'intel' : 'apple'}.pkg`);
  const parts = ['--package-path', work, '--resources', join(HERE, 'mac/resources')];
  run('productbuild', '--distribution', join(work, 'distribution.xml'), ...parts, to);
}

async function windows(out: string, work: string) {
  const files = join(work, 'files');
  await payload('win-x64', files);
  // One file, because Inno Setup would pass over hidden ones, such as .git.
  const tar = join(process.env.SystemRoot ?? '', 'System32/tar.exe');
  run(tar, '-cf', join(work, 'package.tar'), '-C', files, 'source', 'node', 'from');
  const iscc = join(process.env['ProgramFiles(x86)'] ?? '', 'Inno Setup 6/ISCC.exe');
  run(iscc, '/Qp', `/DVersion=${version}`, `/DWork=${work}`, `/O${out}`, join(HERE, 'windows/setup.iss'));
  renameSync(join(out, 'setup.exe'), join(out, `Team-Harness-${version}-windows.exe`));
}

if (import.meta.main) {
  const [what, where] = process.argv.slice(2);
  if (!where || !['mac', 'windows'].includes(what ?? ''))
    throw new Error('Usage: package.ts <mac|windows> <directory>');
  const out = resolve(where);
  mkdirSync(out, { recursive: true });
  for (const arch of what === 'mac' ? (['arm64', 'x64'] as const) : [undefined]) {
    const work = mkdtempSync(join(tmpdir(), 'th-package-'));
    await (arch ? mac(arch, out, work) : windows(out, work));
    rmSync(work, { recursive: true, force: true });
  }
}
