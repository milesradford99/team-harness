// A client for the Agent Client Protocol (https://agentclientprotocol.com): one JSON-RPC message per line on standard
// input and output. This file only sends and receives, whatever the agent is; the driver decides what a message means.
import type { Readable, Writable } from 'node:stream';
import { tr } from '../lang/index.ts';

type Params = Record<string, unknown>;

interface Message {
  id?: number | string;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface AcpHandlers {
  /** Progress reported by the agent (the update in session/update). */
  update?: (u: Params) => void;
  /** A request from the agent; the return value is the answer. Throws if it is not supported. */
  ask?: (method: string, params: Params) => unknown;
}

/** The agent answered with an error. */
export class AcpError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A notice in between is not a message, so skip it. Nobody could catch an error thrown here, and the service would
 * exit.
 */
function parsed(line: string): Message | undefined {
  try {
    const m: unknown = JSON.parse(line);
    return m && typeof m === 'object' ? (m as Message) : undefined;
  } catch {
    return undefined;
  }
}

export class Acp {
  readonly #stdin: Writable;
  readonly #on: AcpHandlers;
  readonly #waiting = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  #seq = 0;
  #rest = '';
  /** The agent has stopped talking: the process exited or closed its output. */
  readonly closed: Promise<void>;

  constructor({ stdin, stdout }: { stdin: Writable; stdout: Readable }, on: AcpHandlers = {}) {
    this.#stdin = stdin;
    this.#on = on;
    // Writing after the process is gone gives EPIPE; what happened can be seen on stdout.
    stdin.on('error', () => {});
    stdout.setEncoding('utf8').on('data', (d: string) => this.#take(d));
    this.closed = new Promise((resolve) => {
      stdout.on('close', () => {
        for (const w of this.#waiting.values()) w.fail(new Error(tr`The agent process exited unexpectedly`));
        this.#waiting.clear();
        resolve();
      });
    });
  }

  /** Split on newlines only: Node's readline also breaks at U+2028, which may appear inside JSON strings. */
  #take(chunk: string) {
    const lines = (this.#rest + chunk).split('\n');
    this.#rest = lines.pop() ?? '';
    for (const l of lines) {
      const m = parsed(l);
      if (m) this.#read(m);
    }
  }

  #read({ id, method, params = {}, result, error }: Message) {
    if (method === undefined) {
      const w = this.#waiting.get(id as number);
      this.#waiting.delete(id as number);
      if (error) w?.fail(new AcpError(error.code, error.message));
      else w?.done(result);
    } else if (id === undefined) {
      if (method === 'session/update') this.#on.update?.((params.update ?? {}) as Params);
    } else {
      try {
        if (!this.#on.ask) throw new Error(tr`${method} is not supported`);
        this.#send({ id, result: this.#on.ask(method, params) });
      } catch (e) {
        this.#send({ id, error: { code: -32601, message: (e as Error).message } });
      }
    }
  }

  #send(m: object) {
    this.#stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }

  call<T>(method: string, params: Params = {}): Promise<T> {
    const id = ++this.#seq;
    return new Promise<T>((done, fail) => {
      this.#waiting.set(id, { done: done as (v: unknown) => void, fail });
      this.#send({ id, method, params });
    });
  }

  notify = (method: string, params: Params) => this.#send({ method, params });

  /** Nothing more to say; the agent finishes and exits by itself. */
  end = () => this.#stdin.end();
}
