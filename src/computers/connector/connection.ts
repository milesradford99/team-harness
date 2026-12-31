// The connection to the service: the computer connects outwards and reconnects by itself; if it is disconnected longer
// than the service allows, it stops all tasks on this side (INV-09).
import { connect, type TLSSocket } from 'node:tls';
import type { ComputerPlace } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { encode, FrameReader, type Head } from '../frames.ts';
import { Link } from '../link.ts';
import { HOME, type Pairing, programVersion, swapProgram, TASKS } from './home.ts';
import { Turn } from './turn.ts';

/**
 * How it ended: the owner disconnected it, the program has a new version, or the service no longer accepts this
 * computer.
 */
export type Ended = 'left' | 'updated' | 'refused';

const CONNECT_MS = 10_000;
const MAX_WAIT_MS = 10_000;
/**
 * Only after being disconnected this many times in a row right after the handshake does it count as unpaired: that also
 * happens once or twice while the service restarts.
 */
const REFUSALS = 4;

export interface ConnectionOptions {
  pairing: Pairing;
  claude: string;
  driver: ComputerPlace['driver'];
  say: (text: string) => void;
}

export class Connection {
  readonly #o: ConnectionOptions;
  readonly #turns = new Map<string, Turn>();
  readonly #version = programVersion();
  #link: { id: string; link: Link } | undefined;
  #socket: TLSSocket | undefined;
  #grace: NodeJS.Timeout | undefined;
  #graceMs = 60_000;
  #refused = 0;
  #tries = 0;
  #news: Buffer[] = [];
  #done: ((how: Ended) => void) | undefined;

  constructor(o: ConnectionOptions) {
    this.#o = o;
  }

  run(): Promise<Ended> {
    return new Promise((done) => {
      this.#done = (how) => {
        this.#done = undefined;
        this.stopAll();
        this.#socket?.destroy();
        done(how);
      };
      this.#dial();
    });
  }

  /** Tells the service before the window closes, so it need not wait for the timeout. */
  bye() {
    this.stopAll();
    this.#done = undefined;
    this.#socket?.end(encode({ t: 'bye' }));
  }

  stopAll() {
    for (const t of [...this.#turns.values()]) t.stop();
  }

  #dial() {
    const { pairing } = this.#o;
    const socket = connect({
      ...{ host: pairing.host, port: pairing.port, key: pairing.key, cert: pairing.cert },
      // Only accepts the very certificate it got when pairing and ignores names and issuers.
      ...{ ca: [pairing.server], checkServerIdentity: () => undefined, minVersion: 'TLSv1.3' as const },
    });
    this.#socket = socket;
    let [met, open, heard] = [false, false, Date.now()];
    let ping: NodeJS.Timeout | undefined;
    const slow = setTimeout(() => socket.destroy(), CONNECT_MS);
    const write = (head: Head, body?: Uint8Array) => void socket.write(encode(head, body));
    socket.setNoDelay(true);
    socket.on('secureConnect', () => {
      met = true;
      const { sep, driver } = { sep: process.platform === 'win32' ? '\\' : '/', driver: this.#o.driver };
      const { id = '', link } = this.#link ?? {};
      write({
        t: 'hello',
        version: this.#version,
        link: id,
        got: link?.got ?? 0,
        home: HOME,
        tasks: TASKS,
        sep,
        driver,
      });
    });
    const reader = new FrameReader((head, body) => {
      if (head.t === 'welcome') {
        open = true;
        clearTimeout(slow);
        this.#welcome(head, write);
        // Counts as disconnected if nothing came back for half of the time allowed: after closing the lid or changing
        // the network it takes the system long to report it.
        ping = setInterval(() => {
          if (Date.now() - heard > this.#graceMs / 2) socket.destroy();
          else write({ t: 'ping' });
        }, this.#graceMs / 6);
      } else this.#receive(head, body);
    });
    socket.on('data', (b) => {
      heard = Date.now();
      try {
        reader.push(b);
      } catch (e) {
        socket.destroy(e as Error);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clearInterval(ping);
      clearTimeout(slow);
      this.#refused = met && !open ? this.#refused + 1 : 0;
      this.#closed(open);
    });
  }

  #welcome({ link, got, grace }: Head, put: (head: Head, body?: Uint8Array) => void) {
    clearTimeout(this.#grace);
    this.#grace = undefined;
    [this.#tries, this.#graceMs] = [0, Number(grace)];
    if (this.#link?.id !== link) {
      // The service restarted, or it gave up waiting and treats everything here as stopped.
      this.stopAll();
      this.#link = { id: String(link), link: new Link((h, b) => this.#message(h, b)) };
    }
    this.#link?.link.attach(put, Number(got));
    this.#o.say(tr`Connected. Closing this window disconnects it.`);
  }

  #receive(head: Head, body: Buffer) {
    if (head.t === 'leave') return this.#done?.('left');
    if (head.t !== 'program') return this.#link?.link.receive(head, body);
    this.#news.push(body);
    if (!head.end) return;
    swapProgram(JSON.parse(Buffer.concat(this.#news).toString('utf8')) as Record<string, string>);
    this.#done?.('updated');
  }

  #message(head: Head, body: Buffer) {
    const run = String(head.run);
    if (head.t !== 'run') return this.#turns.get(run)?.receive(head, body);
    const say = (h: Head, b?: Uint8Array) => void this.#link?.link.send(h, b);
    this.#o.say(tr`A task started`);
    const ended = () => {
      this.#turns.delete(run);
      this.#o.say(tr`The task ended`);
    };
    this.#turns.set(run, new Turn({ head, claude: this.#o.claude, say, ended }));
  }

  #closed(wasOpen: boolean) {
    this.#link?.link.detach();
    this.#news = [];
    if (!this.#done) return;
    if (this.#refused >= REFUSALS) return this.#done('refused');
    if (wasOpen) this.#o.say(tr`Disconnected, reconnecting`);
    else if (this.#tries === 3)
      this.#o.say(
        tr`The service cannot be reached for now. Make sure the computer is on the internal network. Trying again`,
      );
    this.#grace ??= setTimeout(() => {
      if (this.#turns.size) this.#o.say(tr`Disconnected for too long; the tasks on this computer were stopped`);
      this.stopAll();
      this.#link = undefined;
    }, this.#graceMs);
    setTimeout(() => this.#done && this.#dial(), Math.min(500 * 2 ** this.#tries++, MAX_WAIT_MS));
  }
}
