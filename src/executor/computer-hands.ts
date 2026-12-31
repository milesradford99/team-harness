// The agent stays on the machine of the service and works on a member's computer through the connection (D-95). The
// local agent still talks to the model, so it does not matter which agent it is, how it signs in or whether a network
// line is used, and no credentials go to that computer. There, only a program that acts for it is started
// (computers/connector/hands.ts).
import type { ComputerPort, ComputerProcess, Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { computerTools, reachGuide, type ScreenTool, screenTools } from './computer-tools.ts';

const DENIED = {
  status: 403,
  headers: {},
  body: { async *[Symbol.asyncIterator]() {} },
};

/**
 * The longest to wait after stopping, same as on-computer.ts: when the connection is lost, the computer stops by itself
 * (INV-09).
 */
const STOP_MS = 6000;

interface Waiting {
  done: (v: unknown) => void;
  failed: (e: Error) => void;
}

/**
 * The program on the computer that acts for the agent. It is gone after a long disconnection; once the computer is
 * back, the next use starts another one, and earlier commands no longer exist.
 */
export class Hands {
  readonly #port: ComputerPort;
  readonly #computer: string;
  readonly #sessionKey: string;
  readonly #waiting = new Map<number, Waiting>();
  #process: ComputerProcess | undefined;
  #gone: Promise<void> = Promise.resolve();
  #ready: Promise<ScreenTool[]> = Promise.resolve([]);
  #seq = 0;
  #over = false;

  constructor(port: ComputerPort, computer: string, sessionKey: string) {
    this.#port = port;
    this.#computer = computer;
    this.#sessionKey = sessionKey;
  }

  /** Starts it and returns the screen tools available; empty if they are not installed or do not start. */
  open(): Promise<ScreenTool[]> {
    this.#start();
    return this.#ready;
  }

  async ask<T>(what: object): Promise<T> {
    if (!this.#process) this.#start();
    await this.#ready;
    return (await this.#send(what)) as T;
  }

  async close() {
    this.#over = true;
    this.#process?.kill('SIGKILL');
    await Promise.race([this.#gone, new Promise((r) => setTimeout(r, STOP_MS).unref())]);
  }

  #start() {
    const place = this.#port.place(this.#computer, this.#sessionKey);
    if (!place || this.#over)
      throw new Error(
        tr`The computer is not connected. Ask the requester to open "Team Harness" on that computer, then continue`,
      );
    const child = this.#port.start(this.#computer, {
      ...{ sessionKey: this.#sessionKey, hands: true, args: [], env: {}, files: [] },
      // There is no agent over there, so nobody should be asking the model (INV-18).
      model: async () => DENIED,
      received: () => {},
      log: () => {},
    });
    this.#process = child;
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      for (const l of lines) this.#heard(l);
    });
    // When the member closes the connection window, the other side stops first and then disconnects, and only the exit
    // is visible; after a long disconnection, error comes first.
    let why = tr`the computer was disconnected, or the program on it exited`;
    child.on('error', (e) => {
      why = e.message;
    });
    this.#gone = new Promise((done) =>
      child.once('exit', () => {
        this.#process = undefined;
        for (const w of this.#waiting.values()) w.failed(new Error(tr`This step may not have finished: ${why}`));
        this.#waiting.clear();
        done();
      }),
    );
    const { driver } = place;
    this.#ready = driver
      ? this.#send({ do: 'tools', driver }).then(
          (r) => (r as { tools: ScreenTool[] }).tools,
          () => [],
        )
      : Promise.resolve([]);
  }

  #send(what: object): Promise<unknown> {
    const id = ++this.#seq;
    return new Promise((done, failed) => {
      if (!this.#process) return failed(new Error(tr`The computer has been disconnected`));
      this.#waiting.set(id, { done, failed });
      this.#process.stdin.write(`${JSON.stringify({ id, ...what })}\n`);
    });
  }

  #heard(line: string) {
    let r: { id?: number; ok?: unknown; error?: string };
    try {
      r = JSON.parse(line);
    } catch {
      return;
    }
    const w = this.#waiting.get(Number(r.id));
    this.#waiting.delete(Number(r.id));
    if (r.error !== undefined) w?.failed(new Error(String(r.error)));
    else w?.done(r.ok ?? {});
  }
}

/**
 * A layer around the local executor: a turn that needs the computer gets a few more tools for it and some instructions;
 * everything else stays the same.
 */
export function withHands(local: Executor, port: ComputerPort): Executor {
  async function* reach(req: TurnRequest, computer: string): AsyncIterable<TurnEvent> {
    const place = port.place(computer, req.sessionKey);
    if (!place) {
      const said = tr`Your computer is not connected. Open "Team Harness" on it, then try again`;
      return yield { type: 'ended', sessionId: req.resume, outcome: 'error', error: said, said };
    }
    const hands = new Hands(port, computer, req.sessionKey);
    // When Stop is clicked, work on that computer stops at once, without waiting for the local agent to finish
    // (INV-09).
    const stop = () => void hands.close();
    req.signal?.addEventListener('abort', stop);
    try {
      const screen = screenTools(await hands.open(), hands);
      yield* local.runTurn({
        ...req,
        tools: [...(req.tools ?? []), ...computerTools(hands), ...screen],
        guide: [req.guide, reachGuide(place, screen.length > 0)].filter(Boolean).join('\n\n'),
      });
    } finally {
      req.signal?.removeEventListener('abort', stop);
      await hands.close();
    }
  }
  return {
    ...local,
    runTurn: (req) => (req.computer ? reach(req, req.computer) : local.runTurn(req)),
  };
}
