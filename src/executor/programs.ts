// Where the agents' programs are on the machine and how to install them: claude and agy in direct mode, and Pi (none of
// them is installed together with team-harness).
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import type { AgentName } from './agent.ts';
import { onPath } from './toolchains.ts';
import { CLAUDE_NO_TELEMETRY, lineEnv } from './turn-env.ts';

/**
 * Before a turn, the Agent SDK and bundledClaude read the libc version from Node's diagnostic report. By default the
 * report also looks up the name of every address this process is connected to, one after the other, and everything else
 * waits. With the made-up addresses some VPNs give out, that can take 10 seconds per connection. The command does this
 * for the whole process when it starts.
 */
export function reportWithoutNetwork() {
  Object.assign(process.report, { excludeNetwork: true });
}

export interface Program {
  /** Name of the command. */
  command: string;
  title: string;
  /** The npm package; for those not on npm, script is the official install command. */
  spec?: string;
  script?: string;
  /** How to update when the version is too old; if missing, install again. */
  update?: string;
  /**
   * The version that was tested: another major version may have a different protocol, and a lower minor version lacks
   * something.
   */
  tried?: { major: number; minor: number };
}

const AGY_INSTALLER = 'https://antigravity.google/cli/install.sh';

export const PROGRAMS: Record<AgentName, Program> = {
  'claude-code': { command: 'claude', title: 'Claude Code', spec: '@anthropic-ai/claude-code' },
  pi: {
    ...{ command: 'pi', title: 'Pi', spec: '@earendil-works/pi-coding-agent@1.11.0' },
    tried: { major: 1, minor: 11 },
  },
  // The official install script verifies the checksum and installs to ~/.local/bin.
  antigravity: {
    ...{ command: 'agy', title: 'Antigravity', script: `curl -fsSL ${AGY_INSTALLER} | bash`, update: 'agy update' },
    tried: { major: 1, minor: 6 },
  },
};

export const installOf = ({ spec, script }: Pick<Program, 'spec' | 'script'>) =>
  spec ? `npm install -g ${spec}` : `${script}`;

export function findProgram({ command }: Program): string | undefined {
  const file = onPath(command);
  return file && realpathSync(file);
}

/** The real path of this program in PATH; if there is none, throws and says how to install it. */
export function needProgram(name: AgentName): string {
  const program = PROGRAMS[name];
  const file = findProgram(program);
  if (!file) throw new Error(tr`${program.command} was not found. Install it first: ${installOf(program)}`);
  return file;
}

const require = createRequire(import.meta.url);

/**
 * The official Claude Code program installed with the Agent SDK, also used in sandbox mode. On Linux there is one for
 * each of the two libcs; pick the one for this system.
 */
export function bundledClaude(): string {
  const { platform, arch } = process;
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  const musl = platform === 'linux' && !report.header?.glibcVersionRuntime;
  return require.resolve(`@anthropic-ai/claude-agent-sdk-${platform}-${arch}${musl ? '-musl' : ''}/claude`, {
    paths: [require.resolve('@anthropic-ai/claude-agent-sdk')],
  });
}

/**
 * The command line options that send Claude Code through the splitter. Its own settings file overrides environment
 * variables, even for `auth login` (tested), and only --settings overrides that. The proxy address contains a secret,
 * and others on the machine could see it on the command line, so it goes into a file only this account can read; call
 * remove afterwards.
 */
export function lineArgs(proxy: string | undefined): { args: string[]; remove: () => void } {
  if (!proxy) return { args: [], remove: () => {} };
  const dir = mkdtempSync(join(tmpdir(), 'th-line-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify({ env: { ...CLAUDE_NO_TELEMETRY, ...lineEnv(proxy) } }), { mode: 0o600 });
  return { args: ['--settings', file], remove: () => rmSync(dir, { recursive: true, force: true }) };
}
