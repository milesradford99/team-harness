// Checks the exit of the line (D-77): looks at the exit IP and region once at start, and later only when there is a
// request to send and the last look was over 10 minutes ago; without tasks it does not ask.
// If it differs from what the admin confirmed, model requests are stopped, and resumed automatically once it is back.
// With an ISP the IP must match; without one only the region does, since VPNs often switch nodes.

import { tr } from '../lang/index.ts';
import { LineError } from './line.ts';
import type { Send } from './line-send.ts';

export interface Exit {
  ip: string;
  /** The two-letter code of the country or region, such as US. */
  region: string;
}

/** How long a check counts; after that it looks again before sending. */
const FRESH_MS = 10 * 60_000;
/** While stopped, how long before a request makes it look again. */
const AGAIN_MS = 15_000;
const TIMEOUT_MS = 30_000;
/**
 * How long before looking again when the lookup failed or the exit is wrong. With nobody waiting, the wait doubles each
 * time, up to FRESH_MS, so that a long outage does not lead to constant asking. It is also how long an answer to a real
 * request shows that the line works.
 */
const RETRY_MS = 30_000;
/**
 * How long lookups have to keep failing, with no request getting through either, to count as disconnected. In a week of
 * use, 14 outages were either over within 62 seconds or lasted more than 4 minutes.
 */
const LOST_MS = 90_000;

/** The site answered, so the line works, but the answer does not say where it exits. */
class NoExit extends LineError {}

/**
 * Which IP the other side sees through this line. Always uses a new connection, which is the only way to see the
 * current exit.
 */
export async function seeExit(send: Send, url: string): Promise<Exit> {
  const r = await send(url, {
    headers: new Headers({ connection: 'close' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((e: Error) => {
    if (e instanceof LineError) throw e;
    throw new LineError(tr`the exit cannot be looked up (${new URL(url).host}): ${e.message}`);
  });
  const text = (await r.text()).slice(0, 4000);
  const [, ip] = /^ip=([\da-f.:]+)\s*$/im.exec(text) ?? [];
  const [, region] = /^loc=([A-Z]{2})\s*$/im.exec(text) ?? [];
  if (!r.ok || !ip || !region)
    throw new NoExit(
      tr`the exit cannot be looked up: ${new URL(url).host} returned ${r.status} without an IP and region`,
    );
  return { ip, region };
}

export interface LineSeen {
  /** Missing if it was never looked up. */
  exit?: Exit | undefined;
  problem?: string | undefined;
  unsure?: string | undefined;
  stopped: boolean;
  down: boolean;
}

export interface GuardOptions {
  send: Send;
  url: string;
  /** The exit confirmed by the admin. */
  expected: Exit;
  /** The IP must match too (with an ISP). */
  fixed: boolean;
  /**
   * Called when a check or a request shows how the line is. stopped: model requests are stopped; down: it has been
   * failing for a while, the line is probably broken; only problem: it failed just now, too early to tell; unsure: the
   * line works but the exit could not be looked up, so the last one known still counts.
   */
  onCheck: (r: LineSeen) => void;
  freshMs?: number | undefined;
}

export class LineGuard {
  readonly #o: GuardOptions;
  /** Not checked yet counts as stopped: nothing is sent without knowing where it goes out. */
  #problem: LineError | undefined = new LineError(tr`the exit has not been checked yet`);
  #at = 0;
  #exit: Exit | undefined;
  /** Since when nothing gets through. */
  #lostAt: number | undefined;
  /** Since when lookups fail or find the wrong exit. */
  #badAt: number | undefined;
  /** How many lookups in a row failed or found the wrong exit. */
  #bad = 0;
  /** When a real request was last answered through the line. */
  #heardAt = 0;
  #again: NodeJS.Timeout | undefined;
  #stopped = false;
  #checking: Promise<void> | undefined;

  constructor(o: GuardOptions) {
    this.#o = o;
  }

  /** No wait is longer than a check counts; tests shorten that. */
  #ms = (ms: number) => Math.min(ms, this.#o.freshMs ?? FRESH_MS);

  /**
   * Checks once. If the exit cannot be looked up and it was checked before, nothing changes: if the line is really
   * broken, requests fail by themselves. If it was never checked, requests stay stopped.
   */
  check(): Promise<void> {
    this.#checking ??= this.#look().finally(() => {
      this.#at = Date.now();
      this.#checking = undefined;
    });
    return this.#checking;
  }

  async #look() {
    const { send, url, expected, fixed, onCheck } = this.#o;
    let exit: Exit;
    try {
      exit = await seeExit(send, url);
    } catch (e) {
      if (!this.#stopped) this.#missed(e as LineError);
      return;
    }
    this.#exit = exit;
    this.#lostAt = undefined;
    clearTimeout(this.#again);
    this.#again = undefined;
    const same = exit.region === expected.region && (!fixed || exit.ip === expected.ip);
    const now = tr`${exit.ip} (${exit.region})`;
    this.#problem = same
      ? undefined
      : new LineError(
          tr`the exit is now ${now}, not the confirmed ${expected.ip} (${expected.region}), so model requests are stopped`,
        );
    // While stopped, keep looking even without requests, so that waiting tasks can go on soon.
    if (same) [this.#bad, this.#badAt] = [0, undefined];
    else this.#later();
    onCheck({ exit, problem: this.#problem?.message, stopped: !same, down: false });
  }

  /** The exit could not be looked up. */
  #missed(e: LineError) {
    const { onCheck } = this.#o;
    const exit = this.#exit;
    this.#later();
    if (!this.#problem && (e instanceof NoExit || this.#heard())) {
      this.#lostAt = undefined;
      return onCheck({ exit, unsure: e.message, stopped: false, down: false });
    }
    // A wrong exit stays the reason until a lookup shows otherwise.
    const wrong = this.#problem && exit;
    if (this.#problem && !wrong) this.#problem = e;
    this.#lostAt ??= Date.now();
    const down = Date.now() - this.#lostAt >= this.#ms(LOST_MS);
    onCheck({ exit, problem: (wrong ? this.#problem : e)?.message, stopped: this.#problem !== undefined, down });
  }

  #heard = () => Date.now() - this.#heardAt < this.#ms(RETRY_MS);

  #later() {
    if (this.#stopped) return;
    clearTimeout(this.#again);
    this.#badAt ??= Date.now();
    this.#again = setTimeout(() => void this.check(), this.#ms(RETRY_MS * 2 ** this.#bad++));
    this.#again.unref();
  }

  /**
   * Looks again if the last look was long enough ago: a tenth of how long it has been bad, so that people notice little
   * of the delay and a long outage still costs few lookups.
   */
  #soon() {
    const bad = Date.now() - (this.#badAt ?? Date.now());
    if (Date.now() - this.#at < this.#ms(Math.max(RETRY_MS, bad / 10))) return false;
    void this.check();
    return true;
  }

  /** A request could not be sent through the line: look now, or a little later if there was a look just now. */
  failed() {
    if (this.#stopped || this.#heard()) return;
    if (!this.#soon() && !this.#again) this.#later();
  }

  /** A request was answered through the line. Only a lookup can tell if the exit is right, so stopped stays stopped. */
  worked() {
    this.#heardAt = Date.now();
    if (this.#stopped || this.#problem || this.#lostAt === undefined) return;
    this.#lostAt = undefined;
    this.#o.onCheck({ exit: this.#exit, stopped: false, down: false });
    // The VPN may have switched to another node while it was down.
    void this.check();
  }

  /** Tasks are waiting for the line to work again. */
  wanted() {
    if (!this.#stopped && this.#badAt !== undefined) this.#soon();
  }

  /** Returns if model requests may be sent, throws the reason if not. */
  async ready(): Promise<void> {
    if (Date.now() - this.#at > this.#ms(this.#problem ? AGAIN_MS : FRESH_MS)) await this.check();
    if (this.#problem) throw this.#problem;
  }

  stop() {
    clearTimeout(this.#again);
    this.#stopped = true;
  }
}
