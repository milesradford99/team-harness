// The Feishu long connection: the machine running the service needs no public IP, and the SDK reconnects by itself.
import { setTimeout as delay } from 'node:timers/promises';
import * as lark from '@larksuiteoapi/node-sdk';
import { tr } from '../lang/index.ts';
import { longConnectionAgent } from './feishu-proxy.ts';

/**
 * How long to wait for the long connection at startup; after that startup continues anyway and the SDK keeps
 * reconnecting.
 */
const START_WAIT_MS = 15_000;

export interface SocketTuning {
  /**
   * If nothing arrives for this many seconds after a ping, the connection is considered half dead, closed and
   * reconnected.
   * The SDK restarts the timer with every ping, so this only works if it is shorter than the ping interval set by the
   * platform (120 seconds for Feishu).
   */
  pingTimeoutSec: number;
  /** How long the handshake may take. */
  handshakeTimeoutMs: number;
  /**
   * When to try again by ourselves after the connection has ended. Feishu asks the SDK to wait up to 30 seconds, and
   * 120 after every failure, during which the bot hears nothing; but most of the time only a network or a proxy was
   * switched on this side. After these the waits are those of Feishu, so an outage there is not made worse.
   */
  hurryMs: number[];
}

export const SOCKET_TUNING: SocketTuning = {
  pingTimeoutSec: 30,
  handshakeTimeoutMs: 15_000,
  hurryMs: [1000, 3000, 5000, 10_000, 20_000],
};

export interface SocketOptions extends SocketTuning {
  appId: string;
  appSecret: string;
  domain: string;
  log: (msg: string, level?: 'warn' | 'info') => void;
}

export class FeishuSocket {
  readonly #o: SocketOptions;
  #ws: lark.WSClient | undefined;
  /** The latest round of trying again; an earlier one gives up. */
  #round = 0;

  constructor(o: SocketOptions) {
    this.#o = o;
  }

  /**
   * Returns only once the long connection is really up: nobody receives events pushed before that, and the platform
   * waits 3 seconds to push them again.
   */
  async start(eventDispatcher: lark.EventDispatcher) {
    const ready = Promise.withResolvers<void>();
    let before = false;
    const open = async () => {
      const { appId, appSecret, domain, log } = this.#o;
      const agent = longConnectionAgent(domain);
      const back = () => {
        if (before) log(tr`The long connection is back`, 'info');
        before = true;
        ready.resolve();
      };
      this.#ws?.close({ force: true });
      this.#ws = new lark.WSClient({
        ...(agent ? { agent } : {}),
        ...{ appId, appSecret, domain },
        logger: this.#logger(),
        loggerLevel: lark.LoggerLevel.warn,
        onReady: back,
        onError: (e) => ready.reject(new Error(tr`Cannot open the Feishu long connection: ${e.message}`)),
        onReconnecting: () => void this.#hurry(open),
        onReconnected: back,
        handshakeTimeoutMs: this.#o.handshakeTimeoutMs,
        wsConfig: { pingTimeout: this.#o.pingTimeoutSec },
      });
      await this.#ws.start({ eventDispatcher });
    };
    await open();
    void this.#hurry(open);
    await Promise.race([ready.promise, delay(START_WAIT_MS, undefined, { ref: false })]);
  }

  /** A new client tries at once, and goes on with the waits of Feishu if that fails. */
  async #hurry(open: () => Promise<void>) {
    const round = ++this.#round;
    for (const ms of this.#o.hurryMs) {
      await delay(ms, undefined, { ref: false });
      if (round !== this.#round || this.online()) return;
      // Not while it is trying, which may take a while.
      const { nextConnectTime = 0 } = this.#ws?.getConnectionStatus() ?? {};
      if (nextConnectTime > Date.now()) await open();
    }
  }

  online = (): boolean => this.#ws?.getConnectionStatus().state === 'connected';

  stop = () => {
    this.#round++;
    this.#ws?.close({ force: true });
  };

  /** The SDK's log goes through ours too instead of straight to the console. */
  #logger() {
    const text = (args: unknown[]) => args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    const error = (...args: unknown[]) => this.#o.log(text(args));
    const warn = (...args: unknown[]) => this.#o.log(text(args), 'warn');
    return { error, warn, info: () => {}, debug: () => {}, trace: () => {} };
  }
}
