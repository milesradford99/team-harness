// The agents "installed on the machine" in tests: Claude Code is the program that ships with the Agent SDK, Pi is the
// one in the dev dependencies, and Antigravity, which is not on npm, is a fixed version downloaded from its official
// address and used only after its checksum matches.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Lab } from './lab.ts';

const require = createRequire(import.meta.url);

/** The Claude Code program that ships with the Agent SDK. */
export const claudeProgram = () =>
  require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`, {
    paths: [require.resolve('@anthropic-ai/claude-agent-sdk')],
  });
const piProgram = () => fileURLToPath(new URL('../../node_modules/.bin/pi', import.meta.url));

const AGY = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512';
/**
 * This version's files and SHA-512 from the official manifest (the one https://antigravity.google/cli/install.sh
 * reads).
 */
const AGY_FILES: Record<string, [path: string, sha512: string]> = {
  'linux-x64': [
    'linux-x64/cli_linux_x64.tar.gz',
    'ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272',
  ],
  'linux-arm64': [
    'linux-arm/cli_linux_arm64.tar.gz',
    '4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265',
  ],
};

/**
 * Outside the repository, so that cloning again or reinstalling dependencies needs no new download. Some tests change
 * HOME, so it is fixed at the start.
 */
const AGY_CACHE = join(homedir(), '.cache/team-harness-test/agy-1.6.4');
const AGY_PROGRAM = join(AGY_CACHE, 'antigravity');

/**
 * The official agy. Tests download nothing: without it they fail and say how to prepare, instead of skipping silently.
 */
function antigravityProgram(): string {
  if (!existsSync(AGY_PROGRAM))
    throw new Error(
      'This machine has no agy for tests. Run npm run test:prepare first; it downloads about 110 MB, once per machine',
    );
  return AGY_PROGRAM;
}

/** Downloads agy, about 110 MB, or does nothing when it is there. Needs access to storage.googleapis.com. */
function downloadAntigravity() {
  if (existsSync(AGY_PROGRAM)) return;
  const [path, sha512] = AGY_FILES[`${process.platform}-${process.arch}`] ?? [];
  if (!path) throw new Error(`no agy registered for ${process.platform}-${process.arch}: test/support/agents.ts`);
  mkdirSync(dirname(AGY_CACHE), { recursive: true });
  const dir = mkdtempSync(`${AGY_CACHE}-`);
  const pack = join(dir, 'agy.tar.gz');
  execFileSync('curl', ['-fsSL', '--retry', '3', '-o', pack, `${AGY}/${path}`], { stdio: 'inherit' });
  const got = createHash('sha512').update(readFileSync(pack)).digest('hex');
  if (got !== sha512) throw new Error(`wrong checksum for the downloaded agy: ${got}`);
  execFileSync('tar', ['-xzf', pack, '-C', dir, 'antigravity']);
  rmSync(pack);
  renameSync(dir, AGY_CACHE);
}

/** A directory with only agy. */
export function antigravityPath(lab: Pick<Lab, 'dir'>): string {
  const bin = lab.dir('bin-');
  symlinkSync(antigravityProgram(), join(bin, 'agy'));
  return bin;
}

/** A directory with only claude and pi, to put first in PATH. */
export function agentPath(lab: Pick<Lab, 'dir'>): string {
  const bin = lab.dir('bin-');
  symlinkSync(claudeProgram(), join(bin, 'claude'));
  symlinkSync(piProgram(), join(bin, 'pi'));
  return `${bin}:${process.env.PATH}`;
}

if (import.meta.main) downloadAntigravity();
