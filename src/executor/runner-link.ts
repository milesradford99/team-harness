// The service's end of the runner channel: starts the runner, passes every outbound request it reports to the gateway
// for a decision, and binds this turn to the channel (INV-07). For the IPC protocol itself see ipc.ts.
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import type { EgressDecider, EgressRequest, EgressVerdict, TurnRequest } from '../contracts/index.ts';
import { language, tr } from '../lang/index.ts';
import type { Launch, RunIn, Sandboxed } from './agent.ts';
import { denialLine } from './denials.ts';
import type { BrainToRunner, RunnerToBrain } from './ipc.ts';
import { type SessionPaths, sandboxSpec } from './session-dir.ts';
import { overlayLaunch, snapshotView } from './snapshot-view.ts';
import { loginEnv } from './snapshots.ts';
import { placeTeamCommands } from './team-commands.ts';
import { projectEnv } from './turn-env.ts';

export const RUNNER = fileURLToPath(new URL('./runner.ts', import.meta.url));

type EgressMessage = Extract<RunnerToBrain, { t: 'egress' }>;

export interface LinkOptions {
  dataDir: string;
  run: RunIn;
  req: TurnRequest;
  paths: SessionPaths;
  /** The agent's working directory. */
  cwd: string;
  /** Refused requests are noted here and given to the model at the end of a tool call (denials.ts). */
  denials: string[];
  /** The directory of the shared snapshot this thread uses; without it, the machine's own environment (D-75). */
  snapshot?: string;
  projectsUrl?: string;
}

/** The team commands brought over in direct mode. Read-only sessions cannot run commands and do not need them. */
function teamInit({ run, req, snapshot, paths, cwd }: LinkOptions) {
  if (!('direct' in run) || !snapshot || req.readTools) return {};
  return { team: placeTeamCommands(paths, snapshot, cwd, run.direct.team.trust) };
}

function sandboxInit({ req, snapshot, paths, dataDir }: LinkOptions, { decider }: Sandboxed, argv: string[]) {
  const mirrors = (req.repos ?? []).map((r) => r.mirror);
  const system = snapshot ? snapshotView(paths.root, dataDir, loginEnv(snapshot), argv) : undefined;
  const sandbox = sandboxSpec(dataDir, paths, decider.reachableHosts, mirrors, argv, system?.programs);
  return { sandbox, ...(system ? { system } : {}) };
}

/**
 * Starts the runner, which starts the agent process in the sandbox (or directly), and binds this turn to its IPC
 * channel.
 */
export const spawnRunner =
  (o: LinkOptions): Launch =>
  (s) => {
    const argv = [s.command, ...s.args];
    const { snapshot, paths, run } = o;
    const start = [process.execPath, RUNNER];
    const sandbox = 'sandbox' in run ? run.sandbox : undefined;
    const { toolsUrl } = 'sandbox' in run ? run.sandbox : run.direct.team;
    const [program, ...args] = sandbox && snapshot ? overlayLaunch(paths.root, snapshot, start) : start;
    const runner = spawn(program as string, args, {
      cwd: o.paths.run,
      env: { ...s.env, ...projectEnv(s.env, o.projectsUrl), TH_TOOLS_URL: toolsUrl, TEAM_HARNESS_LANGUAGE: language },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    });
    // The service writes the log; the runner only gets a pipe.
    const log = createWriteStream(o.paths.runnerLog, { flags: 'a' });
    log.on('error', (e) => console.error(tr`Cannot write the runner log: ${e.message}`));
    runner.stderr?.pipe(log);
    // The sandbox's command line contains the session directory; without a sandbox it is the agent itself, recognized
    // by its path.
    const link = new RunnerLink(runner, o, sandbox?.decider, sandbox ? o.paths.root : s.command);
    runner.on('message', (m: RunnerToBrain) => link.receive(m));
    link.send({
      t: 'init',
      ...(sandbox ? sandboxInit(o, sandbox, argv) : teamInit(o)),
      ...{ argv, cwd: o.cwd },
    });
    // The first two entries of stdio are 'pipe', so stdin and stdout always exist.
    return runner as SpawnedProcess;
  };

class RunnerLink {
  private readonly runner: ChildProcess;
  private readonly o: LinkOptions;
  private readonly decider: EgressDecider | undefined;
  /** Something that is always in the command line of the process, used in cleanup to be sure it is the right one. */
  private readonly marker: string;

  constructor(runner: ChildProcess, o: LinkOptions, decider: EgressDecider | undefined, marker: string) {
    this.runner = runner;
    this.o = o;
    this.decider = decider;
    this.marker = marker;
  }

  send(m: BrainToRunner) {
    if (this.runner.connected) this.runner.send(m);
  }

  receive(m: RunnerToBrain) {
    if (m.t === 'egress') return void this.egress(m);
    const state = { runnerPid: this.runner.pid, pgid: m.pgid, ipc: m.ipc, marker: this.marker };
    writeFileSync(this.o.paths.runnerState, JSON.stringify(state));
  }

  private async egress(m: EgressMessage) {
    let verdict: EgressVerdict;
    try {
      if (!this.decider) throw new Error(tr`Requests in direct mode do not come through here.`);
      verdict = await this.decider.decide(this.request(m));
    } catch (e) {
      verdict = {
        action: 'deny',
        reason: tr`Internal error in the Team Harness gateway; the request was refused: ${(e as Error).message}`,
      };
    }
    if (verdict.action === 'deny') this.o.denials.push(denialLine(m.method, m.url, verdict.reason));
    this.send({ t: 'verdict', id: m.id, verdict });
  }

  /**
   * The turn is known only from this channel (INV-07): sessionKey, turnId and commander come from the turn itself;
   * messages do not contain them and are not consulted.
   */
  private request(m: EgressMessage): EgressRequest {
    const { sessionKey, turnId, commander, readOnly } = this.o.req;
    const { method, url, headers } = m;
    return { sessionKey, turnId, commander, ...(readOnly ? { readOnly } : {}), method, url, headers };
  }
}
