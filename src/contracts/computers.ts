// The contract for computers (D-85), which members pair with the service. session asks whether one can be used and
// starts pairing; executor starts agent processes on them. Both are implemented by computers.
// A computer is not trusted: it can only exchange the content of the turn it was given, and whatever it claims about
// who it is or which turn it serves does not count (INV-18).
import type { Readable, Writable } from 'node:stream';
import type { TicketNotice } from './access.ts';
import type { Identity } from './channel.ts';

export interface ComputerInfo {
  id: string;
  /** The name the computer reported when pairing. */
  name: string;
  /** macOS, Windows or Linux, for people to read. */
  system: string;
  online: boolean;
  /** The owner allowed every task from their private chat to use it, until they withdraw that (D-134). */
  always: boolean;
}

/**
 * Where a task that needs a computer comes from, which decides whether its owner has to confirm it (D-134).
 * private: the owner asked for it in their private chat with the bot; unheard: it runs there, but not from words they
 * sent in the chat, such as one from the task page; shared: others can talk in the chat and see the result; agreed: a
 * run of a scheduled task whose content, including the computer, the owner confirmed.
 */
export type ComputerUseFrom = 'private' | 'unheard' | 'shared' | 'agreed';

/** For the session layer. Only its owner can use a computer, whichever chat they ask in (INV-18). */
export interface ComputerDesk {
  /** The computers this person has paired and not removed. */
  of(owner: Identity): ComputerInfo[];
  /**
   * Starts pairing: asks an admin first if this was never approved; otherwise privately sends the person a command.
   * Returns what to tell the agent.
   */
  connect(by: Identity): string;
  /**
   * Disconnects a computer, and unpairs it with forget. Returns what to tell the agent; throws if there is no such
   * computer.
   */
  leave(by: Identity, name: string | undefined, forget: boolean): string;
  /**
   * From now on every task asks again, and what runs on the computer because of the lasting permission stops. Returns
   * what to tell the agent; throws if there is no such computer.
   */
  withdraw(by: Identity, name: string | undefined): string;
  /**
   * Asked before every turn: whether this task may use this computer now. If the owner has not confirmed it for this
   * task yet, gives a notice for them to click in person. away: it is only not connected at the moment.
   */
  check(
    task: { sessionKey: string; title: string; from: ComputerUseFrom },
    computer: string,
    who: Identity,
  ): { ok: true } | { ok: false; reason: string; notice?: TicketNotice; away?: true };
  /** Whether they confirmed it for this session before, it still counts, and the computer is connected. Never asks. */
  confirmed(sessionKey: string, computer: string, who: Identity): boolean;
}

/** The place prepared for this turn on the computer. Paths are written the way that computer writes them. */
export interface ComputerPlace {
  name: string;
  system: string;
  home: string;
  /** The working directory of this thread, with in/ and out/ below it. */
  dir: string;
  inbox: string;
  outbox: string;
  /** The program that operates the screen; missing if the computer has none. */
  driver?: { command: string; args: string[] } | undefined;
}

export interface ModelAsk {
  method: string;
  /** The path starting from `/v1/`. */
  path: string;
  headers: Record<string, string>;
  body: Buffer;
  signal: AbortSignal;
}

export interface ModelReply {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
}

/** A turn to run on the computer. */
export interface ComputerJob {
  sessionKey: string;
  /**
   * Starts only the program that acts for the agent (connector/hands.ts), not the agent itself, which stays with the
   * service (D-95). args and model are not used.
   */
  hands?: boolean;
  args: string[];
  /** Extra environment variables for the agent, without any credential in them. */
  env: Record<string, string>;
  /** Files placed before the start; paths are relative to the working directory and separated by `/`. */
  files: { path: string; data: Buffer; executable?: boolean }[];
  /**
   * The agent calls the model. The turn decides whom it is attributed to, and the service adds the credential, which
   * the computer never gets.
   */
  model(ask: ModelAsk): Promise<ModelReply>;
  /**
   * Files the computer hands back at the end to be posted to the thread. Their names come from the computer and must be
   * checked before use.
   */
  received(name: string, data: Buffer): void;
  /** What the agent wrote to standard error. */
  log(text: string): void;
}

/**
 * A process running on the computer, which looks like a local child process. A connection lost for too long and being
 * stopped both end in exit.
 */
export interface ComputerProcess {
  stdin: Writable;
  stdout: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: 'error', listener: (error: Error) => void): void;
}

/** For the executor. */
export interface ComputerPort {
  /** Returns the prepared place if the computer is connected right now. */
  place(computer: string, sessionKey: string): ComputerPlace | undefined;
  /** Starts a turn. If the computer is not connected, the returned process ends with error at once. */
  start(computer: string, job: ComputerJob): ComputerProcess;
}
