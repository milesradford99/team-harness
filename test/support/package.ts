// Installs a copy the way users do: packed with npm pack, unpacked, with dependencies linked from the repository by the
// lockfile. What runs is the installed command, not the source in the repository.
// Nothing is downloaded from npm: a real install needs hundreds of MB. Only production dependencies are linked, so
// using a dev dependency as a real one fails here.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * dir is an empty directory on the same disk as the repository (Lab's onDisk); returns the path of the installed
 * team-harness command.
 */
export function installPackage(dir: string): string {
  execFileSync('npm', ['pack', '--offline', '--pack-destination', dir], { cwd: ROOT, stdio: 'pipe' });
  const pack = join(dir, readdirSync(dir).find((f) => f.endsWith('.tgz')) as string);
  const app = join(dir, 'node_modules/team-harness');
  mkdirSync(app, { recursive: true });
  execFileSync('tar', ['-xzf', pack, '-C', app, '--strip-components=1']);
  rmSync(pack);
  const { packages } = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  // Nested ones are linked with their parent; ones only for other systems are not installed.
  const own = Object.entries<{ dev?: boolean; devOptional?: boolean }>(packages)
    .filter(([path, { dev, devOptional }]) => path && !dev && !devOptional && !path.includes('/node_modules/'))
    .map(([path]) => path)
    .filter((path) => existsSync(join(ROOT, path)));
  execFileSync('cp', ['-al', '--parents', ...own, dir], { cwd: ROOT });
  const { bin } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  const program = join(app, bin['team-harness']);
  // npm adds the executable bit when installing.
  chmodSync(program, 0o755);
  mkdirSync(join(dir, 'node_modules/.bin'));
  const command = join(dir, 'node_modules/.bin/team-harness');
  symlinkSync(program, command);
  return command;
}
