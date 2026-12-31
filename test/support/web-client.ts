// The "browser" for scenario tests: opens the pages of team-harness, reads them, fills in forms, presses buttons and
// waits for a page to move on. It runs no scripts and takes only the real server-side path.
import { type ChildProcess, spawn } from 'node:child_process';
import { request } from 'node:http';
import { cleanEnv } from './brain.ts';

export interface Seen {
  status: number;
  /** The address without the token, such as `guide/model`. */
  at: string;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

export class WebClient {
  readonly base: string;
  readonly output: string;
  readonly #child: ChildProcess;
  /** The page it is on now: forms are submitted from here. */
  at = '';

  private constructor(child: ChildProcess, base: string, output: string) {
    this.#child = child;
    this.base = base;
    this.output = output;
  }

  /** Starts `team-harness` and waits for it to print the address. BROWSER is true, so nothing really opens. */
  static start(command: string, args: string[], env: Record<string, string> = {}): Promise<WebClient> {
    const child = spawn(command, args, {
      env: { ...cleanEnv(), BROWSER: 'true', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return new Promise((resolve, reject) => {
      let out = '';
      const seen = (c: Buffer) => {
        out += c;
        const url = /http:\/\/127\.0\.0\.1:\d+\/\S+\//.exec(out)?.[0];
        if (url) resolve(new WebClient(child, url, out));
      };
      child.stdout.on('data', seen);
      child.stderr.on('data', seen);
      child.on('exit', () => reject(new Error(`the web page did not start: ${out}`)));
    });
  }

  /** The lowest-level request, with any headers: for trying attacks. */
  raw(path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Seen> {
    return new Promise((resolve, reject) => {
      const url = new URL(path, this.base);
      const headers = { host: url.host, ...o.headers };
      const req = request(url, { method: o.method ?? 'GET', headers }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => {
          body += c;
        });
        const at = url.href.replace(this.base, '');
        res.on('end', () => resolve({ status: res.statusCode ?? 0, at, body, headers: res.headers }));
      });
      req.on('error', reject).end(o.body);
    });
  }

  async #follow(seen: Seen): Promise<Seen> {
    const to = seen.headers.location;
    if (typeof to !== 'string') {
      this.at = seen.at;
      return seen;
    }
    return this.#follow(await this.raw(to));
  }

  open = async (path: string) => this.#follow(await this.raw(path));

  /** Presses a button on the current page. */
  async press(action: string, fields: Record<string, string | string[]> = {}): Promise<Seen> {
    const body = new URLSearchParams(
      Object.entries(fields).flatMap(([k, v]) => [v].flat().map((x): [string, string] => [k, x])),
    ).toString();
    const headers = {
      origin: new URL(this.base).origin,
      referer: `${this.base}${this.at}`,
      'content-type': 'application/x-www-form-urlencoded',
    };
    return this.#follow(await this.raw(`do/${action}`, { method: 'POST', headers, body }));
  }

  /** A part of the page that arrives later. */
  part = async (name: string) => (await this.raw(`part/${name}`)).body;

  /** When the part being waited for is ready, the whole page moves on. */
  async moved(part: string, ms = 20_000): Promise<Seen> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      // While the pages are handed over to another process, nobody answers for a moment; the browser waits as well.
      const seen = await this.raw(`part/${part}`).catch((e) => {
        if (!['ECONNREFUSED', 'ECONNRESET'].includes(e.code)) throw e;
      });
      if (!seen) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      const { headers, body } = seen;
      if (typeof headers['x-done'] === 'string') return this.open(headers['x-done']);
      if (/class="say bad"/.test(body)) throw new Error(`${part} failed: ${text(body)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`${part} did not move on within ${ms / 1000} seconds`);
  }

  async stop() {
    const gone = new Promise((r) => this.#child.once('exit', r));
    this.#child.kill('SIGTERM');
    await gone;
  }
}

/** The visible text of the page. */
export const text = (body: string) =>
  body
    .replace(/<(style|script)[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(
      /&(quot|#39|lt|gt|amp);/g,
      (_, e) => ({ quot: '"', '#39': "'", lt: '<', gt: '>', amp: '&' })[e as string] ?? '',
    )
    .replace(/\s+/g, ' ');
