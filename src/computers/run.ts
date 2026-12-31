// A turn on a computer as the service sees it: with stdin, stdout and exit like a child process on this machine
// (contracts/computers.ts).
// It belongs to the turn that started it, whatever the messages from the computer say (INV-07, INV-18).
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ComputerJob, ComputerProcess } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { type Head, pieces } from './frames.ts';

const MAX_ASK = 32 * 1024 * 1024;
const MAX_FILE = 30 * 1024 * 1024;
const MAX_FILES = 10;
/** Requests to the model at the same time: the main agent plus a few subagents never need this many. */
const MAX_ASKS = 32;
/**
 * How long to wait for an answer after telling the computer to stop; it counts as stopped even without one, as the
 * other side cleans up by itself once disconnected too long.
 */
const KILL_MS = 5000;

type Say = (head: Head, body?: Uint8Array) => void;
interface Ask {
  head: Head;
  body: Buffer[];
  size: number;
  abort: AbortController;
}

export class Run extends EventEmitter implements ComputerProcess {
  readonly id: string;
  readonly stdin: Writable;
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  readonly #job: ComputerJob;
  readonly #say: Say;
  readonly #asks = new Map<number, Ask>();
  readonly #files = new Map<string, Buffer[]>();
  #timer: NodeJS.Timeout | undefined;

  constructor(id: string, job: ComputerJob, send: Say) {
    super();
    this.id = id;
    this.#job = job;
    this.#say = (head, body) => send({ ...head, run: id }, body);
    this.stdin = new Writable({
      write: (chunk: Buffer, _, done) => {
        for (const p of pieces(chunk)) this.#say({ t: 'in' }, p);
        done();
      },
      final: (done) => {
        this.#say({ t: 'in-end' });
        done();
      },
    });
    // An error event nobody listens to would make the whole service exit.
    this.on('error', () => {});
  }

  begin() {
    const { sessionKey, args, env, files, hands = false } = this.#job;
    this.#say({ t: 'run', task: sessionKey, args, env, hands });
    for (const f of files) {
      this.#say({ t: 'put', path: f.path, executable: !!f.executable });
      for (const p of pieces(f.data)) this.#say({ t: 'put-data', path: f.path }, p);
    }
    this.#say({ t: 'go' });
  }

  receive(head: Head, body: Buffer) {
    if (this.exitCode !== null) return;
    const i = Number(head.i);
    if (head.t === 'out') this.stdout.write(body);
    else if (head.t === 'err') this.#job.log(body.toString('utf8'));
    else if (head.t === 'exit') this.finish(Number(head.code) || 0);
    else if (head.t === 'file') this.#file(String(head.name), body, !!head.end);
    else if (head.t === 'ask' && this.#asks.size < MAX_ASKS)
      this.#asks.set(i, { head, body: [], size: 0, abort: new AbortController() });
    else if (head.t === 'ask-data') this.#more(i, body);
    else if (head.t === 'ask-end') void this.#ask(i);
    else if (head.t === 'ask-gone') this.#drop(i);
  }

  kill(): boolean {
    if (this.exitCode !== null) return false;
    this.killed = true;
    this.#say({ t: 'kill' });
    this.#timer ??= setTimeout(() => this.finish(137), KILL_MS);
    return true;
  }

  /** It ended: a normal exit, stopped, or the computer was disconnected for too long (why). */
  finish(code: number, why?: string) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    clearTimeout(this.#timer);
    for (const i of this.#asks.keys()) this.#drop(i);
    this.stdout.end();
    if (why) this.emit('error', new Error(why));
    this.emit('exit', code, null);
  }

  #file(name: string, body: Buffer, end: boolean) {
    const have = this.#files.get(name) ?? [];
    if (!this.#files.has(name) && this.#files.size >= MAX_FILES) return;
    this.#files.set(name, have);
    have.push(body);
    if (have.reduce((n, b) => n + b.length, 0) > MAX_FILE) have.length = 0;
    if (end && have.length) this.#job.received(name, Buffer.concat(have));
  }

  #more(i: number, body: Buffer) {
    const ask = this.#asks.get(i);
    if (!ask) return;
    ask.size += body.length;
    if (ask.size > MAX_ASK) return this.#drop(i);
    ask.body.push(body);
  }

  #drop(i: number) {
    this.#asks.get(i)?.abort.abort();
    this.#asks.delete(i);
  }

  async #ask(i: number) {
    const ask = this.#asks.get(i);
    if (!ask) return;
    const { head, abort } = ask;
    const say = (h: Head, b?: Uint8Array) => {
      if (this.#asks.has(i)) this.#say({ ...h, i }, b);
    };
    try {
      const headers = Object.fromEntries(Object.entries(Object(head.headers)).map(([k, v]) => [k, String(v)]));
      const { signal } = abort;
      const [method, path] = [String(head.method), String(head.path)];
      const reply = await this.#job.model({ method, path, headers, body: Buffer.concat(ask.body), signal });
      say({ t: 'head', status: reply.status, headers: reply.headers });
      for await (const chunk of reply.body) for (const p of pieces(chunk)) say({ t: 'data' }, p);
      say({ t: 'end' });
    } catch (e) {
      if (!abort.signal.aborted) this.#job.log(tr`The model request was not completed: ${(e as Error).message}\n`);
      say({ t: 'broken' });
    } finally {
      this.#asks.delete(i);
    }
  }
}
