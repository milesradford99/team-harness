// The runner: one per turn, started by the service, running outside the sandbox. It holds this session's own srt proxy
// (INV-07), puts the whole agent process into the sandbox, and passes every outbound request to the service for a
// decision. In direct mode there is no sandbox: it starts the process and cleans up when disconnected (D-63), and keeps
// a process around that brings over the team's commands (D-86). stdin and stdout go straight to the agent; fd 3 is the
// IPC with the service.
import { spawn } from 'node:child_process';
import { readlinkSync } from 'node:fs';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import type { EgressVerdict } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { type BrainToRunner, credentialMaskingIn, mayConnect, type RunnerToBrain, type SandboxSpec } from './ipc.ts';
import { killChildren, killTurn } from './process-tree.ts';
import { insideArgv, onSnapshot, type SnapshotView } from './snapshot-view.ts';
import { holdTeam, withTeam } from './team-commands.ts';

const toBrain = (m: RunnerToBrain) => process.send?.(m);
if (!process.send) {
  console.error(tr`The runner can only be started by the Team Harness service.`);
  process.exit(2);
}

// The fd of the IPC channel. Node removes NODE_CHANNEL_FD from the environment on start, before this can read it, so go
// by the convention: 3.
const IPC_FD = 3;

let sandboxed = true;
let child: ReturnType<typeof spawn> | undefined;
const kill = () => {
  if (child?.pid) killTurn(child.pid, sandboxed);
};

// INV-09: as soon as the channel to the service breaks (it exited or was killed), kill the agent's whole process group
// and exit.
process.on('disconnect', () => {
  kill();
  process.exit(1);
});
// Wherever it exits from, including while the sandbox is only half started. The process kept in direct mode exits by
// itself (team-commands.ts).
process.on('exit', () => {
  if (sandboxed) killChildren();
});
// Sent when someone clicks Stop or the service ends the turn. If the sandbox is not up yet, exit right away and do not
// start it.
process.on('SIGTERM', () => (child ? kill() : process.exit(143)));
// Ctrl-C in a terminal reaches both the service and the runner. The service decides; when it exits, the handler above
// cleans up.
process.on('SIGINT', () => {});

let seq = 0;
const pending = new Map<number, (v: EgressVerdict) => void>();
const askBrain = (id: number, req: Omit<Extract<RunnerToBrain, { t: 'egress' }>, 't' | 'id'>) =>
  new Promise<EgressVerdict>((resolve) => {
    pending.set(id, resolve);
    toBrain({ t: 'egress', id, ...req });
  });

function agentEnv() {
  const env = { ...process.env };
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  // Meant for the runner; the agent may be working on Team Harness itself.
  delete env.TEAM_HARNESS_LANGUAGE;
  return env;
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Wraps the command in the sandbox and returns the shell command to run. */
async function wrap(argv: string[], sandbox: SandboxSpec, system?: SnapshotView): Promise<string> {
  const masking = credentialMaskingIn(sandbox);
  if (masking) throw new Error(tr`Refused to start the sandbox (INV-01): ${masking}`);
  // srt treats HTTP(S)_PROXY in its environment as an upstream proxy and does not check for private addresses on
  // connections through it. The host's proxy settings must not silently become part of the gateway: an upstream proxy
  // has to be given in the configuration.
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
    delete process.env[k];
    delete process.env[k.toLowerCase()];
  }
  // Throwing and refusing both mean refusal (srt fails closed).
  const filterRequest = async (req: Request) => {
    const v = await askBrain(++seq, { method: req.method, url: req.url, headers: Object.fromEntries(req.headers) });
    return v.action === 'allow'
      ? { action: 'allow' as const, removeHeaders: v.removeHeaders, setHeaders: v.setHeaders }
      : { action: 'deny' as const, reason: v.reason, status: v.status };
  };
  await SandboxManager.initialize(
    { ...sandbox, network: { ...sandbox.network, filterRequest } },
    async ({ host, port }) => mayConnect(host, port),
  );
  const inside = system ? insideArgv(argv) : argv;
  const command = await SandboxManager.wrapWithSandbox(inside.map(shellQuote).join(' '));
  return system ? onSnapshot(command, system, sandbox.filesystem, agentEnv()) : command;
}

async function start({ argv, cwd, sandbox, system, team }: Extract<BrainToRunner, { t: 'init' }>) {
  sandboxed = !!sandbox;
  const env = agentEnv();
  if (team && (await holdTeam(team))) env.PATH = withTeam(env.PATH, team);
  const [command, ...args] = sandbox ? [await wrap(argv, sandbox, system)] : argv;
  // A process group of its own makes it easy to clean up as a whole. Only 0, 1 and 2 are inherited; the agent does not
  // get the IPC on fd 3.
  const options = { cwd, shell: sandboxed, detached: true, env, stdio: 'inherit' } as const;
  child = spawn(command as string, args, options);
  child.on('error', (e) => {
    console.error(tr`Cannot start the agent:`, e);
    process.exit(3);
  });
  child.on('exit', async (code, signal) => {
    if (sandboxed) await SandboxManager.reset().catch(() => {});
    process.exit(code ?? (signal ? 128 : 1));
  });
  let ipc = '';
  try {
    ipc = readlinkSync(`/proc/self/fd/${IPC_FD}`);
  } catch {}
  if (child.pid) toBrain({ t: 'started', pgid: child.pid, ipc });
}

process.on('message', (m: BrainToRunner) => {
  if (m.t === 'init') {
    start(m).catch((e) => {
      console.error(tr`Cannot start the runner:`, e);
      process.exit(3);
    });
  } else if (m.t === 'verdict') {
    pending.get(m.id)?.(m.verdict);
    pending.delete(m.id);
  }
});
