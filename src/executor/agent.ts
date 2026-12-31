// What an agent has to provide to be supported (D-63). The session directory, repositories, notes, stopping and cleanup
// are in executor.ts and do not depend on the agent; runner-link.ts decides whether it runs in a sandbox or directly.
// The agent only has three things of its own: how to start it, how to turn what it says into TurnEvents, and where its
// transcript is and how to read it.
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import type { ComputerPlace, EgressDecider, TurnEvent, TurnModel, TurnRequest } from '../contracts/index.ts';
import type { Additions } from './additions.ts';
import type { RecordPiece } from './record-types.ts';
import type { SessionPaths } from './session-dir.ts';

export type AgentName = 'claude-code' | 'pi' | 'antigravity';

/** What the team provides; needed in both modes (D-86). */
export interface TeamAccess {
  /** Address of the server-side tools, which the `th` command connects to (D-79). */
  toolsUrl: string;
}

/** Runs in a sandbox: all outbound traffic goes through the gateway, and models through the service's relay. */
export interface Sandboxed extends TeamAccess {
  decider: EgressDecider;
  /** Model address in the sandbox: the service's model relay, not the upstream model service (gateway.md). */
  modelUrl: string;
  /** Name of the main model. */
  model: string;
  /** Thinking effort, in the agent's own terms; without it, the default applies (D-104). */
  effort?: string | undefined;
  /** Context window in tokens; without it, the default applies (context-window.ts, D-106). */
  context?: number | undefined;
  /** Whether the model can see images. If not, images are replaced with a note instead of being sent (D-74). */
  images: boolean;
}

/**
 * How team credentials reach the agent in direct mode: requests go through the service's splitter, which swaps them in
 * (D-86).
 */
export interface DirectTeam extends TeamAccess {
  /** Proxy address for a turn. */
  proxy: (turnId: number) => string;
  /** Hosts connected at the moment. If there are none, the agent's own proxy settings are left alone. */
  hosts: () => string[];
  /** The certificate issued by the splitter plus everything this machine trusted already. */
  trust: string;
}

/**
 * Which agent to use in direct mode and where it works. By default the agent installed on the machine, with its own
 * login and settings.
 */
export interface Own {
  /**
   * If given, use a separately signed-in account: settings, transcripts and login are all in this directory, apart from
   * the machine's own (D-78, D-92).
   */
  home?: string;
  /** A specific model; without it, the agent's own settings apply. */
  model?: string;
  /** Thinking effort; without it, the agent's own settings apply (D-104). */
  effort?: string;
  /** Context window in tokens; without it, the default applies (D-106). */
  context?: number;
  /** Every thread works in this directory; without it, each thread gets a new one. */
  dir?: string;
  /** false leaves out the tools that come with the signed-in account; only Claude Code has them (D-119). */
  accountTools?: boolean;
}

/** Direct mode: runs on this machine itself, without a sandbox. */
export interface Direct extends Own {
  team: DirectTeam;
  /** A network line is on, so model requests have to go through the splitter to use it (D-77). */
  line: boolean;
  /**
   * Only to see what it would send (D-84): model requests go to this local address, no real login is needed, and no
   * transcript is kept (rehearsal.ts).
   */
  rehearse?: string;
}

/**
 * Runs on a member's computer; only for a particular turn (on-computer.ts, D-85). The model settings are the same as in
 * the sandbox.
 */
export interface OnComputer extends Pick<Sandboxed, 'model' | 'effort' | 'context' | 'images'> {
  place: ComputerPlace;
}

export type RunIn = { sandbox: Sandboxed } | { direct: Direct };

/** Another model, everything else unchanged. */
export const using = <T extends { model?: string; effort?: string | undefined }>(
  own: T,
  { name, effort }: TurnModel,
): T => {
  const { effort: _, ...rest } = own;
  return { ...rest, model: name, ...(effort ? { effort } : {}) } as T;
};
/**
 * The model for this turn in the sandbox: the one asked for by name if there is one; address and account stay the same
 * (D-107).
 */
export const boxOf = (own: Sandboxed, model: TurnModel | undefined): Sandboxed =>
  model ? { ...using(own, model), images: model.images ?? false } : own;

/** Starts the agent process: wrapped in the runner, with stdin and stdout passed straight through. */
export type Launch = (s: Pick<SpawnOptions, 'command' | 'args' | 'env'>) => SpawnedProcess;

export interface TurnJob {
  run: RunIn | { computer: OnComputer };
  req: TurnRequest;
  paths: SessionPaths;
  /** The directory the agent works in. */
  cwd: string;
  resume: string | undefined;
  launch: Launch;
  /** Text appended to the agent's system prompt. */
  append: string;
  /** Requests the gateway refused in this turn that the model has not been told about yet (denials.ts). */
  denials: string[];
  /** Messages added during the turn are taken from here. */
  additions: Additions;
}

export type Ended = Extract<TurnEvent, { type: 'ended' }>;

/**
 * Where in the configuration directory transcripts are and how to read them: one directory with a folder per working
 * directory, and a JSONL file per session.
 */
export interface Transcripts {
  dir: string;
  /** If each session has a folder of its own, where in it the transcript is. */
  inside?: string;
  /** file is relative to dir. */
  isFile(file: string, sessionId: string): boolean;
  /** What a line contains; empty if there is nothing to show. */
  read(line: unknown): RecordPiece[];
  /**
   * Other folders a session keeps: subagent transcripts, tool results that are too long. Left out if there are none.
   */
  folder?(file: string): string;
  /** Where subagent transcripts are. file is the session's own; both are relative to this directory. */
  child?(file: string, agentId: string): string;
}

export interface Agent {
  readonly name: AgentName;
  readonly transcripts: Transcripts;
  /**
   * The configuration directory when the service's system account uses this agent itself; used in direct mode and for
   * manual takeover.
   */
  ownConfig(): string;
  /** The command that continues a session in a terminal; program replaces the default program name. */
  resumeCommand(sessionId: string, program?: string): string;
  /** Name of the option that sets the thinking effort in a terminal. */
  readonly effortFlag: string;
  /**
   * Gives the command the same context window when continuing in a terminal; left out where a terminal has no way to
   * set it (D-106).
   */
  withWindow?(command: string, own: Own, cwd: string): string;
  /** One run. The final event is the return value; executor.ts decides whether to start over. */
  run(job: TurnJob): AsyncGenerator<TurnEvent, Ended>;
}
