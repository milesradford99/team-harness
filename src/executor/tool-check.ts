// For checks: starts a real sandbox as a turn of a task would, and runs each development tool of this machine once.
// Administrators should see in the checks that a tool does not work, instead of the agent finding out halfway through.
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EgressDecider, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { spawnRunner } from './runner-link.ts';
import { prepare, sessionPaths } from './session-dir.ts';
import { KINDS, onPath } from './toolchains.ts';
import { sandboxEnv } from './turn-env.ts';

export interface ToolCheck {
  name: string;
  /** Why it does not work; missing if it does. */
  problem?: string;
}

const NOBODY: Identity = { channel: 'terminal', id: 'doctor', name: 'doctor' };
const OFFLINE: EgressDecider = {
  reachableHosts: [],
  decide: async () => ({ action: 'deny', reason: tr`Checks do not access the network.` }),
};
const TIMEOUT_MS = 60_000;

/** Tools that come with the system are not checked: outside the home directory, the sandbox sees the same ones. */
const SYSTEM = new Set(['/usr/bin', '/bin']);

/** Tries the development tools in PATH one by one. Throws if the sandbox does not start. */
export async function checkTools(dataDir: string): Promise<ToolCheck[]> {
  const kinds = KINDS.filter((k) => {
    const file = onPath(k.program);
    return file && !SYSTEM.has(dirname(file));
  });
  if (!kinds.length) return [];
  // As long as a real session ID, since the path of the sandbox's socket has a length limit.
  const sessionKey = randomBytes(6).toString('hex');
  const paths = sessionPaths(dataDir, sessionKey);
  prepare(paths);
  try {
    const script = kinds.map((k, i) => `r=$( { ${k.probe}; } 2>&1 ); echo "@${i} $? $(echo "$r" | tail -n 1)"`);
    const said = await runOnce(dataDir, paths, script.join('\n'));
    return kinds.map(({ name }, i) => {
      const [, code, last] = new RegExp(`^@${i} (\\d+) ?(.*)$`, 'm').exec(said.out) ?? [];
      if (code === undefined) throw new Error(said.why || tr`The sandbox gave no output`);
      return code === '0' ? { name } : { name, problem: tr`${last || tr`no output`} (exit code ${code})` };
    });
  } finally {
    rmSync(paths.root, { recursive: true, force: true });
  }
}

function lastLine(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '';
  } catch {
    return '';
  }
}

function runOnce(dataDir: string, paths: ReturnType<typeof sessionPaths>, script: string) {
  const launch = spawnRunner({
    dataDir,
    run: { sandbox: { decider: OFFLINE, modelUrl: '', toolsUrl: '', model: '', images: false } },
    req: { sessionKey: '', turnId: 0, commander: NOBODY, prompt: '' },
    paths,
    cwd: paths.ws,
    denials: [],
  });
  const child = launch({ command: '/bin/sh', args: ['-c', script], env: sandboxEnv(paths, NOBODY) });
  child.stdin.end();
  let out = '';
  child.stdout.on('data', (d) => {
    out += d;
  });
  return new Promise<{ out: string; why: string }>((resolve) => {
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      // Let what is left in the pipe be read first.
      setImmediate(() => resolve({ out, why: lastLine(paths.runnerLog) || tr`Sandbox exit code ${String(code)}` }));
    });
  });
}
