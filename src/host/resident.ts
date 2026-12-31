// What stays running on the computer (D-122): keeps the virtual machine on, tells it the addresses of the computer,
// opens the ports the service asks for, and updates itself when asked to. launch.ts starts it again when it ends.
import { setTimeout as delay } from 'node:timers/promises';
import { tr } from '../lang/index.ts';
import { Channel } from './channel.ts';
import { answer, type Status } from './control.ts';
import { note, setNote } from './home.ts';
import { network } from './network.ts';
import { type FromHost, type FromService, PROTOCOL } from './protocol.ts';
import { Relay } from './relay.ts';
import { fetchLatest, speaking, use } from './versions.ts';
import type { Vm } from './vm.ts';
import { localPorts, Way } from './way.ts';

/** launch.ts starts it again, with another version if `current` changed. */
const AGAIN = 75;
const LOOK_MS = Number(process.env.TH_HOST_LOOK_MS ?? 5000);
/**
 * How long a new version waits for the service to be updated too, which starts once the program outside is. It may have
 * to download and build, and a person trying out a branch still has to click.
 */
const WAIT_MS = 30 * 60_000;
/** Asking Lima takes a moment, so not every time. */
const VM_EVERY = 6;

/**
 * Memory the virtual machine has used once stays taken from the computer until it is restarted, which happens by itself
 * when there is something to gain: a fresh one takes 1 GB on a Mac and 1.6 GB on Windows, and after heavy work it was
 * over 4 GB. The bot does not answer for about 10 seconds.
 */
const FULL = 3 * 1024 ** 3;
/** Not between two messages of a conversation. */
const IDLE_MS = Number(process.env.TH_HOST_IDLE_MS ?? 30 * 60_000);
/** If it is soon full again, restarting is no help. */
const REST_MS = 6 * 3600_000;

export class Resident {
  readonly #vm: Vm;
  readonly #env: () => Promise<Record<string, string>>;
  readonly #relay: Relay;
  readonly #channel: Channel;
  readonly #way: Way;
  /** The last addresses and ports the virtual machine was told. */
  #told = '';
  #service = false;
  #problem: string | undefined;
  #updating = false;
  #stopping = false;
  /** The service has no work. */
  #free = false;
  /** Commands people are using in the virtual machine. */
  #held = 0;
  /** Since when a restart would interrupt neither. */
  #idle: number | undefined;
  #restarted = Number.NEGATIVE_INFINITY;
  /** With the script of this version. */
  #prepared = false;
  /** What launch.ts is to do next; stopping wins over switching. */
  #code = 0;
  /** The version this process is; `current` is already the next one while switching. */
  readonly #version = note('current');
  readonly #since = Date.now();

  /** env: the proxy set on this computer now. */
  constructor(vm: Vm, env: () => Promise<Record<string, string>>) {
    this.#vm = vm;
    this.#env = env;
    this.#way = new Way({ proxy: env });
    this.#relay = new Relay({ own: () => network().inside, forward: (a, p) => vm.forward(a, p), log: this.#log });
    this.#channel = new Channel({
      open: () => {
        this.#service = false;
        this.#rest({ free: false });
        return vm.spawn(vm.asService(['team-harness', 'outside']));
      },
      heard: (said) => this.#heard(said),
      log: this.#log,
    });
  }

  #log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);

  async run() {
    const reply = {
      status: () => this.status(),
      stop: async () => {
        await this.stop();
        setTimeout(() => process.exit(0), 200);
        return this.status();
      },
      // A person installed another version.
      switch: async () => {
        this.#leave(AGAIN, tr`Switching to version ${note('current')}`);
        return this.status();
      },
    };
    if (!(await answer(reply, (held) => this.#rest({ held })))) return this.#leave(0, tr`It is already running.`);
    process.on('SIGTERM', () => void this.stop().finally(() => process.exit(0)));
    // launch.ts is gone, and nobody would start this one again.
    process.on('disconnect', () => process.exit(1));
    await this.#look(true);
    this.#channel.start();
    for (let n = 1; !this.#stopping; n++) {
      await delay(LOOK_MS);
      await this.#look(n % VM_EVERY === 0);
    }
  }

  async #look(all: boolean) {
    if (this.#stopping) return;
    try {
      // The virtual machine needs it to start.
      await this.#way.listen();
      await this.#way.look();
      const why = all && (await this.#full());
      if (why) {
        this.#log(why);
        await this.#vm.stop();
        // Someone may have stopped it for good meanwhile.
        if (this.#stopping) return;
      }
      if (all && !(await this.#vm.running())) {
        this.#log(tr`Starting the virtual machine`);
        process.send?.('booting');
        await this.#vm.start();
        process.send?.('booted');
        this.#prepared = false;
        this.#told = '';
      }
      if (!this.#prepared) {
        await this.#vm.prepare();
        this.#prepared = true;
      }
      const [now, proxies] = [network(), localPorts(await this.#env())];
      if (this.#told !== JSON.stringify([now, proxies])) {
        await this.#vm.tell(now, proxies);
        this.#told = JSON.stringify([now, proxies]);
      }
      this.#problem = undefined;
    } catch (e) {
      const why = (e as Error).message;
      if (why !== this.#problem) this.#log(why);
      this.#problem = why;
    }
    this.#relay.sync();
  }

  #rest({ free = this.#free, held = this.#held }) {
    [this.#free, this.#held] = [free, held];
    this.#idle = free && !held ? (this.#idle ?? Date.now()) : undefined;
  }

  /** Whether to restart it now for its memory. */
  async #full(): Promise<string | undefined> {
    const now = Date.now();
    if (!this.#idle || now - this.#idle < IDLE_MS || now - this.#restarted < REST_MS) return undefined;
    const much = ((await this.#vm.memory()) ?? 0) > FULL;
    // Measuring took a moment.
    if (!much || this.#idle === undefined || this.#stopping) return undefined;
    this.#restarted = now;
    return tr`Restarting the virtual machine to give memory back to this computer`;
  }

  #heard(said: FromService) {
    this.#rest({ free: said.idle === true && !said.update });
    if (!this.#service) {
      this.#service = true;
      // Reaching the service is what counts as working.
      process.send?.('ready');
      this.#tell({});
    }
    this.#relay.want(said.open);
    if (said.protocol === PROTOCOL && note('met') !== note('current')) setNote('met', note('current'));
    if (said.update) return void this.#update(String(said.update.id));
    setNote('answer', undefined);
    if (said.protocol !== PROTOCOL) this.#follow(said.protocol);
  }

  #tell = (said: Omit<FromHost, 'protocol'>) => this.#channel.tell({ protocol: PROTOCOL, ...said });

  /**
   * The service went back to a version that speaks another protocol. A version that is new here speaks another one too,
   * until the service has been updated.
   */
  #follow(protocol: number) {
    if (note('met') !== note('current') && Date.now() - this.#since < WAIT_MS) return;
    const id = speaking(protocol);
    if (id && id !== note('current') && id !== note('failed')) return this.#switch(id);
    const why = tr`The service and the program on this computer do not fit together. Run team-harness vm update on this computer.`;
    if (this.#problem !== why) this.#log(why);
    this.#problem = why;
  }

  #switch(id: string) {
    use(id);
    this.#leave(AGAIN, tr`Switching to version ${id}`);
  }

  /** Forwarding ends for a few seconds; the virtual machine stays on. */
  #leave(code: number, why: string) {
    if (this.#stopping) return;
    this.#stopping = true;
    this.#code = code;
    this.#log(why);
    this.#channel.close();
    this.#relay.close();
    // The channel gets a moment to pass on what was said last.
    setTimeout(() => this.#code === code && process.exit(code), 200);
  }

  async #update(id: string) {
    // The answer from before the switch, given again until the service has it.
    const done = JSON.parse(note('answer') ?? 'null') as { id: string; changed: boolean; error?: string } | null;
    if (done?.id === id) {
      const went = note('failed');
      const error = done.error ?? (went && tr`Version ${went} did not reach the service, so the one before is back.`);
      return this.#tell({ updated: { id, changed: done.changed, ...(error ? { error } : {}) } });
    }
    if (this.#updating) return;
    this.#updating = true;
    try {
      const next = await fetchLatest({ ...process.env, ...(await this.#env()) });
      const changed = next !== note('current');
      setNote('answer', JSON.stringify({ id, changed }));
      if (changed) return this.#switch(next);
      this.#tell({ updated: { id, changed } });
    } catch (e) {
      const error = (e as Error).message;
      this.#log(error);
      setNote('answer', JSON.stringify({ id, changed: false, error }));
      this.#tell({ updated: { id, error } });
    } finally {
      this.#updating = false;
    }
  }

  async status(): Promise<Status> {
    const [vm, memory] = await Promise.all([this.#vm.status().catch(() => undefined), this.#vm.memory()]);
    return {
      version: this.#version,
      vm,
      service: this.#service,
      ports: this.#relay.list(),
      ...(memory ? { memory } : {}),
      ...(this.#problem ? { problem: this.#problem } : {}),
    };
  }

  async stop() {
    this.#stopping = true;
    this.#code = -1;
    this.#channel.close();
    this.#relay.close();
    this.#service = false;
    await this.#vm.stop();
  }
}
