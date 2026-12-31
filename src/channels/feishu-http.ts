// Sends requests to the Feishu Open Platform: timeouts, retries and error codes. Goes through the Client of the
// official SDK, which fetches and refreshes the tenant token.
// Only uses client.request with a path, not the hundreds of thousands of lines of generated types in the SDK, so that
// upgrades stay small.
// The axios inside the SDK has no timeout by default, so each request gets one here. Network errors, 5xx, rate limits
// and internal Feishu errors are retried with backoff.
import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import type * as lark from '@larksuiteoapi/node-sdk';
import { tr } from '../lang/index.ts';

interface Resp<T> {
  code?: number;
  msg?: string;
  data?: T;
}

export class FeishuApiError extends Error {
  readonly code: number;
  /**
   * Trying again may work: network errors, timeouts, 5xx, rate limits, internal Feishu errors. Retrying permission or
   * parameter errors is useless.
   */
  readonly transient: boolean;
  constructor(code: number, message: string, transient = false) {
    super(message);
    this.code = code;
    this.transient = transient;
  }
}

export interface ApiTuning {
  /** How long a single request may take. */
  timeoutMs: number;
  /** How many more attempts after a failure. */
  retries: number;
  /** The wait before the first retry; doubles each time (plus some randomness). */
  backoffMs: number;
}

export const DEFAULT_TUNING: ApiTuning = { timeoutMs: 15_000, retries: 3, backoffMs: 500 };
/** The app does not have the permission this API needs. */
export const NO_PERMISSION = new Set([99991672, 99991679]);
/** Internal Feishu errors, rate limits, and cards that cannot be updated while someone is clicking them. */
const TRANSIENT_CODES = new Set([2200, 99991400, 230020, 200810]);

/**
 * The logger for the SDK's Client and EventDispatcher. By itself the Client prints failed requests whole, with the token
 * or even the App Secret in them, and the dispatcher warns about every event that the app has subscribed to but that is
 * not used here, such as reactions. All failures are thrown and logged on this side anyway.
 */
export const SILENT = { error() {}, warn() {}, info() {}, debug() {}, trace() {} };

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
type CallOpts = { params?: object; data?: object; headers?: object; timeout?: number; retry?: boolean };

export class FeishuHttp {
  readonly #client: lark.Client;
  readonly #t: ApiTuning;
  readonly #warn: (msg: string) => void;

  constructor(client: lark.Client, tuning: ApiTuning = DEFAULT_TUNING, warn: (msg: string) => void = () => {}) {
    this.#client = client;
    this.#t = tuning;
    this.#warn = warn;
  }

  async call<T>(method: Method, url: string, o: CallOpts = {}) {
    const { retry = true, ...req } = o;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#once<T>(method, url, req);
      } catch (e) {
        if (!retry || !(e instanceof FeishuApiError) || !e.transient || attempt >= this.#t.retries) throw e;
        const wait = this.#t.backoffMs * 2 ** attempt * (1 + Math.random() / 2);
        this.#warn(tr`${e.message}, retrying in ${Math.round(wait)} ms (attempt ${attempt + 1})`);
        await delay(wait, undefined, { ref: false });
      }
    }
  }

  async #once<T>(method: Method, url: string, req: Omit<CallOpts, 'retry'>) {
    let r: Resp<T> & Record<string, unknown>;
    try {
      r = await this.#client.request<Resp<T> & Record<string, unknown>>({
        method,
        url,
        timeout: this.#t.timeoutMs,
        ...req,
      });
    } catch (e) {
      // axios throws on non-2xx responses with Feishu's error code in the body; without a response it is a network
      // error or a timeout.
      const res = (e as { response?: { status?: number; data?: Resp<T> } }).response;
      const code = res?.data?.code ?? -1;
      const status = res?.status ?? 0;
      const transient = !res || status >= 500 || status === 429 || TRANSIENT_CODES.has(code);
      throw new FeishuApiError(code, tr`${method} ${url}: ${res?.data?.msg ?? (e as Error).message}`, transient);
    }
    if (r.code) throw new FeishuApiError(r.code, tr`${method} ${url}: ${r.msg ?? r.code}`, TRANSIENT_CODES.has(r.code));
    return r;
  }

  /**
   * Streams the response and does not retry. On errors, Feishu's error code is in the stream too; it is read before
   * throwing.
   */
  async stream(url: string, params: object, signal: AbortSignal): Promise<Readable> {
    try {
      return await this.#client.request<Readable>({ method: 'GET', url, params, responseType: 'stream', signal });
    } catch (e) {
      const body = (e as { response?: { data?: Readable } }).response?.data;
      const said = body ? await text(body).catch(() => '') : '';
      const code = Number(/"code"\s*:\s*(\d+)/.exec(said)?.[1] ?? -1);
      throw new FeishuApiError(code, tr`GET ${url}: ${said.slice(0, 300) || (e as Error).message}`);
    }
  }
}

/**
 * The SDK shares one token cache per app id: after changing the App Secret, the new client would get the token of the
 * old one and hide whether the new secret is right. Each adapter uses its own.
 */
export function tokenCache(): NonNullable<ConstructorParameters<typeof lark.Client>[0]['cache']> {
  const kept = new Map<string, { value: unknown; until: number | undefined }>();
  return {
    async get(key) {
      const found = kept.get(String(key));
      return found && (!found.until || found.until > Date.now()) ? found.value : undefined;
    },
    async set(key, value, until) {
      kept.set(String(key), { value, until });
      return true;
    },
  };
}
