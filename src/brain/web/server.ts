// The server of the web pages: only listens on 127.0.0.1, with a random token in the address that is different every
// time. Whoever can open it is someone who can run commands on this machine (INV-12):
// the token has to be right, it has to come from this machine, and requests that change something have to come from our
// own pages, all three of them.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gitSource, type Settings, type Source, Versions } from '../../config/index.ts';
import type { BackgroundJobs } from '../../contracts/index.ts';
import { openBackground } from '../../executor/index.ts';
import { tr } from '../../lang/index.ts';
import { readCatalog, type Section } from '../prompts/catalog.ts';
import { systemService } from '../service.ts';
import type { State } from '../state.ts';
import { useZone } from '../zone.ts';
import { settleReply } from './applying.ts';
import { checkLatest } from './console/version.ts';
import { Form, type Moved, type Reply, type Runner, type Screen, settingsOf, type Visit, type Web } from './context.ts';
import { adoptOld } from './guide.ts';
import { html } from './html.ts';
import { lastPage, page } from './layout.ts';
import { repairQuietly } from './repair.ts';
import { ACTS, BACK, FILES, find, PARTS } from './routes.ts';

export interface WebServer {
  url: string;
  token: string;
  /**
   * The address opened in the browser: works only once and for two minutes. It shows up in the list of processes, so it
   * must not be the one with the token.
   */
  ticket(): string;
  /**
   * Fixes problems of the environment that need no password right away (D-82). Only called when it is really used on
   * this machine; demos and trials do not touch the machine.
   */
  repair(): Promise<void>;
  close(): Promise<void>;
}

const TICKET_MS = 2 * 60_000;
/** Even pasting a private key does not need this much. */
const MAX_BODY = 256 * 1024;

/**
 * Another website cannot open it either by pointing its own domain to 127.0.0.1; when forwarded through ssh the port
 * may differ.
 */
const localHost = (host: string | undefined) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '');

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

const random = () => randomBytes(24).toString('base64url');

async function bodyOf(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new Error(tr`The submitted content is too long.`);
    parts.push(c);
  }
  return Buffer.concat(parts).toString('utf8');
}

function send(
  res: ServerResponse,
  status: number,
  body: string,
  o: { nonce?: string; formTo?: string; done?: string } = {},
) {
  const script = o.nonce ? `script-src 'nonce-${o.nonce}'; ` : '';
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // The pages show text written by colleagues and agents: even if some of it was not escaped by mistake, it must not
    // run scripts or send anything out. github.com is for submitting the manifest of the App.
    'content-security-policy': `default-src 'none'; ${script}style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'self' https://github.com${o.formTo ? ` https://${o.formTo}` : ''}; base-uri 'self'; frame-ancestors 'none'`,
    // Links to other websites only carry the host, not the token.
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-content-type-options': 'nosniff',
    ...(o.done ? { 'x-done': o.done } : {}),
  });
  res.end(body);
}

const move = (res: ServerResponse, to: string) =>
  res.writeHead(303, { location: to, 'cache-control': 'no-store' }).end();

const missing: Screen = {
  title: tr`Page not found`,
  at: 'none',
  body: html`<p class="lead">${tr`The content may have been deleted, or the address is wrong.`}</p><div class="end"><a class="btn" href="./">${tr`Back to the overview`}</a></div>`,
};

class Site {
  readonly #w: Web;
  readonly #token: string;
  readonly #tickets = new Map<string, number>();
  /** What to say on the next page after pressing a button; said once and then gone. */
  readonly #said = new Map<string, Reply>();

  constructor(w: Web, resume?: Resume) {
    this.#w = w;
    this.#token = resume?.token ?? random();
    if (resume?.good) this.#said.set('version', { good: resume.good });
  }

  get token(): string {
    return this.#token;
  }

  get base(): string {
    return `/${this.#token}/`;
  }

  ticket(): string {
    const t = random();
    this.#tickets.set(t, Date.now() + TICKET_MS);
    return `/open/${t}`;
  }

  async handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host ?? '';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, first = '', ...rest] = url.pathname.split('/');
    const path = rest.join('/');
    if (!localHost(host)) return send(res, 403, tr`It can only be opened on this machine.`);
    if (first === 'open' && req.method === 'GET') return this.#enter(path, res);
    const visit = { q: url.searchParams, keep: {}, origin: `http://${host}` };
    // GitHub comes back after creating the App, and so do completed sign-ins: they are not told the token, so this is
    // another address that recognizes them by a one-time state.
    if (first === 'back' && req.method === 'GET') {
      const reply = await BACK(this.#w, path, url.searchParams);
      // If it does not match, it must not lead to the admin console: its address has the token, and other users of this
      // machine could get it by making up a state.
      return reply
        ? this.#say(res, reply)
        : send(res, 403, tr`This redirect is no longer valid. Go back to the admin console and try again.`);
    }
    if (!same(first, this.#token))
      return send(res, 403, tr`The link is invalid or has expired. Run team-harness again in the terminal.`);
    // Settings may also have been changed by hand or in another window.
    useZone(settingsOf(this.#w)?.timezone);
    if (this.#w.gone) {
      const nonce = random();
      return send(res, 200, lastPage(this.#w.gone, { base: this.base, nonce }), {
        nonce,
        // Other tabs that are still asking for a part move on to it as well.
        ...(path.startsWith('part/') ? { done: './' } : {}),
      });
    }
    if (req.method === 'POST') return this.#act(path, req, res, visit);
    if (req.method !== 'GET') return send(res, 405, tr`This request method is not supported.`);
    if (path.startsWith('file/')) return this.#file(path.slice('file/'.length), visit, res);
    return path.startsWith('part/') ? this.#part(path, visit, res) : this.#view(path, visit, res);
  }

  #enter(ticket: string, res: ServerResponse) {
    const until = this.#tickets.get(ticket) ?? 0;
    this.#tickets.delete(ticket);
    if (until < Date.now())
      return send(res, 403, tr`This link was already used or has expired. Open the address shown in the terminal.`);
    move(res, this.base);
  }

  async #view(path: string, visit: Visit, res: ServerResponse) {
    const said = this.#said.get(path);
    this.#said.delete(path);
    const screen = (await find(this.#w, path, { ...visit, keep: said?.keep ?? {} })) ?? missing;
    if ('go' in screen) {
      // What was just said comes along and is not lost by changing pages.
      const { go, why } = screen;
      return this.#say(res, said ? { ...said, go } : { go, ...(why ? { bad: why } : {}) });
    }
    const nonce = random();
    const body = page(this.#w, screen, { base: this.base, nonce, said });
    send(res, screen === missing ? 404 : 200, body, { nonce, ...(screen.formTo ? { formTo: screen.formTo } : {}) });
  }

  async #part(path: string, visit: Visit, res: ServerResponse) {
    const name = path.slice('part/'.length);
    const part = Object.hasOwn(PARTS, name) ? PARTS[name] : undefined;
    if (!part) return send(res, 404, '');
    const got = await part(this.#w, visit);
    if (!('go' in got)) return send(res, 200, got.text);
    const { go, ...said } = got;
    if (said.good || said.bad) this.#keep(go, said);
    send(res, 200, '', { done: go });
  }

  async #file(name: string, visit: Visit, res: ServerResponse) {
    const file = Object.hasOwn(FILES, name) ? await FILES[name]?.(this.#w, visit) : undefined;
    if (!file) return send(res, 404, tr`The file does not exist or is still empty.`);
    const headers = { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${file.name}"` };
    res.writeHead(200, { ...headers, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(file.body);
  }

  async #act(path: string, req: IncomingMessage, res: ServerResponse, { origin }: Visit) {
    if (req.headers.origin !== origin)
      return send(res, 403, tr`The request did not come from this page. Use the buttons on the page.`);
    const name = path.startsWith('do/') ? path.slice('do/'.length) : '';
    const act = Object.hasOwn(ACTS, name) ? ACTS[name] : undefined;
    if (!act) return send(res, 404, tr`There is no such action.`);
    // Goes back to the page the button was on unless told otherwise.
    const from = req.headers.referer?.split(this.base)[1] ?? '';
    // Not changed with a button (waiting for a confirmation in Feishu): that page says it itself.
    this.#w.applying = false;
    let reply: Reply;
    try {
      reply = (await act(this.#w, new Form(await bodyOf(req)), origin)) ?? {};
    } catch (e) {
      reply = { bad: (e as Error).message };
    }
    reply = await settleReply(this.#w, reply);
    this.#say(res, { ...reply, go: reply.go ?? from });
  }

  /** Said once that page is reached; `./` is the overview. */
  #keep(go: string, said: Reply) {
    this.#said.set(go.replace(/^\.\/|\?.*$/g, ''), said);
  }

  #say(res: ServerResponse, { go = '', ...said }: Reply) {
    if (said.good || said.bad) this.#keep(go, said);
    move(res, `${this.base}${go}`);
  }
}

/**
 * After a change of version, the admin console of the new version goes on using the same address, so open pages need
 * not be opened again.
 */
export interface Resume {
  port: number;
  token: string;
  /** What to say on the page of versions; empty after switching the language. */
  good: string;
}

export interface StartOptions {
  port?: number;
  fresh?: Pick<Settings, 'agent'>;
  runner?: Runner;
  jobs?: BackgroundJobs;
  versions?: Versions;
  source?: Source;
  resume?: Resume;
  /** Called after changing the version or the language; run.ts does the handover. */
  moved?: Moved;
  /** Called some time after uninstalling. */
  leave?: () => void;
  /** All parts of the prompts; if missing, reads the ones generated when packaging. */
  catalog?: Section[];
}

export async function startWeb(state: State, o: StartOptions = {}): Promise<WebServer> {
  const versions = o.versions ?? Versions.here();
  const source = o.source ?? (versions && (await gitSource(versions.source)));
  const w: Web = {
    state,
    runner: o.runner ?? systemService,
    // The service looks up the addresses and notes them; they are not looked up here, so internal addresses are not
    // needed.
    jobs: o.jobs ?? openBackground(state.dataDir, () => ({ probe: [] })),
    fresh: o.fresh ?? {},
    reachable: new Map(),
    screens: new Map(),
    prompts: new Map(),
    catalog: o.catalog ?? readCatalog(),
    ...(versions ? { versions } : {}),
    ...(source ? { source } : {}),
    ...(o.moved ? { moved: o.moved } : {}),
    ...(o.leave ? { leave: o.leave } : {}),
  };
  adoptOld(w);
  void checkLatest(w);
  const site = new Site(w, o.resume);
  const server = createServer((req, res) => {
    site.handle(req, res).catch((e: Error) => {
      console.error(e);
      if (!res.headersSent)
        send(res, 500, tr`Internal error of the server. See the terminal running team-harness for details.`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.resume?.port ?? o.port ?? 0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}${site.base}`,
    token: site.token,
    ticket: () => `${origin}${site.ticket()}`,
    repair: () => repairQuietly(w),
    close: () => {
      w.feishu?.stop.abort();
      w.change?.stop.abort();
      w.local?.stop.abort();
      w.login?.cancel();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
