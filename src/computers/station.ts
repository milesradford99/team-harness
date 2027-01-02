// A connected computer (D-85): checks the version of the connector, goes on after a short disconnection, and after a
// long one treats all tasks on it as ended.
import { randomBytes } from 'node:crypto';
import type { ComputerJob, ComputerPlace } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { encode, FrameReader, type Head, pieces } from './frames.ts';
import { Link } from './link.ts';
import type { Program } from './program.ts';
import { Run } from './run.ts';

/** A connection: how to write to the other side and how to disconnect. */
export interface Wire {
  write(bytes: Buffer): void;
  drop(): void;
}

interface Shape {
  home: string;
  /** The directory for tasks on this computer, and the separator used there. */
  tasks: string;
  sep: string;
  driver?: ComputerPlace['driver'];
}

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 1000;

/**
 * Places the computer reports: only used for the paths shown to the agent and the programs it starts there, never
 * opened on this side.
 */
function shapeOf({ home, tasks, sep, driver }: Head): Shape | undefined {
  if (!text(home) || !text(tasks) || (sep !== '/' && sep !== '\\')) return undefined;
  const d = driver as { command?: unknown; args?: unknown } | undefined;
  const ok = d && text(d.command) && Array.isArray(d.args) && d.args.every(text);
  return { home, tasks, sep, ...(ok ? { driver: d as NonNullable<Shape['driver']> } : {}) };
}

export class Station {
  readonly #program: Program;
  /**
   * Disconnected longer than this, both sides stop the tasks on that computer (INV-09). The connector uses the same
   * number, which it gets in the welcome.
   */
  readonly #graceMs: number;
  readonly #log: (msg: string) => void;
  readonly #runs = new Map<string, Run>();
  readonly #sessions = new Map<Run, string>();
  #link: { id: string; link: Link } | undefined;
  #wire: Wire | undefined;
  #reader: FrameReader | undefined;
  #shape: Shape | undefined;
  #timer: NodeJS.Timeout | undefined;
  #heard = 0;
  /** The owner disconnected it, so it has to be opened again on the computer. */
  #left = false;

  constructor(program: Program, graceMs: number, log: (msg: string) => void) {
    this.#program = program;
    this.#graceMs = graceMs;
    this.#log = log;
  }

  get online(): boolean {
    return !!this.#wire && !!this.#shape;
  }

  place(sessionKey: string): Omit<ComputerPlace, 'name' | 'system'> | undefined {
    if (!this.online || !this.#shape) return undefined;
    const { home, tasks, sep, driver } = this.#shape;
    const dir = `${tasks}${sep}${sessionKey}`;
    return { home, dir, inbox: `${dir}${sep}in`, outbox: `${dir}${sep}out`, ...(driver ? { driver } : {}) };
  }

  /**
   * A new connection. If the previous one is still there, disconnects it: when a computer changes networks it takes
   * long to notice that the old one is gone.
   */
  connected(wire: Wire) {
    this.#wire?.drop();
    this.#wire = wire;
    this.#heard = Date.now();
    this.#shape = undefined;
    this.#link?.link.detach();
    this.#reader = new FrameReader((head, body) => {
      if (head.t === 'ping') wire.write(encode({ t: 'pong' }));
      else if (head.t === 'hello') this.#hello(wire, head);
      else if (head.t === 'bye') this.drop(tr`The computer was disconnected`);
      else if (this.#shape) this.#link?.link.receive(head, body);
    });
  }

  data(wire: Wire, bytes: Buffer) {
    if (wire !== this.#wire) return;
    this.#heard = Date.now();
    try {
      this.#reader?.push(bytes);
    } catch (e) {
      this.#log(tr`The computer sent something that is not valid and was disconnected: ${(e as Error).message}`);
      wire.drop();
    }
  }

  /**
   * Called every two seconds. The computer says something at least every sixth of the time allowed, and after half of
   * it without a sound it counts as disconnected: when the lid is closed or the cable is pulled, the system takes long
   * to report it.
   */
  tick() {
    if (this.#wire && Date.now() - this.#heard > this.#graceMs / 2) this.#wire.drop();
  }

  closed(wire: Wire) {
    if (wire !== this.#wire) return;
    this.#wire = undefined;
    this.#link?.link.detach();
    this.#timer ??= setTimeout(() => this.#gone(tr`The computer was disconnected for too long`), this.#graceMs).unref();
  }

  /**
   * Disconnects it and stops everything running there. stay: the owner wanted this, so the connector is told not to
   * reconnect by itself.
   */
  drop(why: string, stay = false) {
    this.#gone(why);
    this.#left = stay;
    const wire = this.#wire;
    this.#wire = undefined;
    if (stay) wire?.write(encode({ t: 'leave' }));
    wire?.drop();
  }

  /** Stops what this session runs there; the computer stays connected. */
  stop(sessionKey: string) {
    for (const [run, of] of this.#sessions) if (of === sessionKey) run.kill();
  }

  /** why: it may not start, and this is the reason. */
  start(job: ComputerJob, why?: string): Run {
    const id = randomBytes(8).toString('hex');
    const run = new Run(id, job, (head, body) => {
      if (this.#link?.link.send(head, body) === false)
        this.drop(tr`Too much piled up while the computer was disconnected`);
    });
    if (why || !this.online) {
      // The caller had no chance to listen yet, so says it a moment later.
      setImmediate(() => run.finish(1, why ?? tr`The computer is not connected`));
      return run;
    }
    this.#runs.set(id, run);
    this.#sessions.set(run, job.sessionKey);
    run.once('exit', () => {
      this.#runs.delete(id);
      this.#sessions.delete(run);
    });
    run.begin();
    return run;
  }

  #hello(wire: Wire, head: Head) {
    const say = (h: Head, body?: Uint8Array) => wire.write(encode(h, body));
    if (head.version !== this.#program.version) {
      // The connector follows the version of the service: sends it the new one, and it reconnects after replacing
      // itself.
      const all = [...pieces(Buffer.from(JSON.stringify(this.#program.files)))];
      for (const [n, p] of all.entries()) say({ t: 'program', end: n === all.length - 1 }, p);
      return;
    }
    // A connector that was opened again has no link yet; one that has came back by itself after the network broke just
    // as it was being disconnected.
    if (this.#left && head.link) return this.drop(tr`The computer was disconnected`, true);
    this.#left = false;
    const shape = shapeOf(head);
    if (!shape) return wire.drop();
    // Only goes on if it continues where it left off; if the connector was restarted, the tasks there are gone.
    if (!this.#link || head.link !== this.#link.id) {
      this.#gone(tr`The connector on the computer was restarted`);
      this.#link = { id: randomBytes(8).toString('hex'), link: new Link((h, b) => this.#receive(h, b)) };
    }
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#shape = shape;
    const { id, link } = this.#link;
    say({ t: 'welcome', link: id, got: link.got, grace: this.#graceMs });
    link.attach(say, Number(head.got) || 0);
  }

  #receive(head: Head, body: Buffer) {
    this.#runs.get(String(head.run))?.receive(head, body);
  }

  /** All tasks there are gone. When it connects again, it starts from scratch. */
  #gone(why: string) {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#link?.link.detach();
    this.#link = undefined;
    for (const run of [...this.#runs.values()]) run.finish(1, why);
    this.#runs.clear();
  }
}
