// Tabs in the keeper process (D-93): for a single call, and for an administrator to sign in. Each has its own window
// and closes after use.
import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { tr } from '../lang/index.ts';
import type { Chrome, ChromeEvent } from './browser-chrome.ts';
import { checkCommand, onlyOwn, onSite } from './browser-rules.ts';

/**
 * Closes a tab nobody has connected to, or a login picture nobody has looked at for this long: the other side is
 * probably gone.
 */
const LONELY_MS = 60_000;
/** The longest wait between two steps of a drag: follows the person's own pace without getting stuck. */
const MAX_WAIT_MS = 100;

export interface TabRequest {
  /** The websites it belongs to. */
  hosts: string[];
  /** For an administrator: the URL to open. Without it, the tab is for a call. */
  url?: string;
  /** Where the files that came with the command are. */
  dir?: string;
}

/** A redirect this soon after opening the URL is the website itself going to its login page. */
const ARRIVE_MS = 5_000;

interface Tab extends TabRequest {
  targetId: string;
  sessionId: string;
  seen: number;
  opened: number;
  /** The administrator has clicked or typed in the picture. */
  touched?: boolean;
  /** The page has changed since it was opened; said only once. */
  moved?: 'new' | 'told';
  link?: WebSocket;
  /** The page went to another website by itself. */
  strayed?: string | undefined;
}

/** A step on the picture; the position is a fraction of the width and height. */
interface Step {
  k: 'down' | 'up' | 'move' | 'wheel' | 'key' | 'text';
  x?: number;
  y?: number;
  /** How far to scroll. */
  d?: number;
  /** Milliseconds since the previous step. */
  w?: number;
  key?: string;
  code?: string;
  n?: number;
  m?: number;
  text?: string;
}

export class Tabs {
  readonly #chrome: Chrome;
  readonly #tabs = new Map<string, Tab>();
  /** How many are being opened: their IDs are not known until they have opened. */
  #opening = 0;

  constructor(chrome: Chrome) {
    this.#chrome = chrome;
    chrome.onEvent((e) => this.#hear(e));
  }

  async start() {
    await this.#chrome.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    await this.#chrome.send('Target.setDiscoverTargets', { discover: true });
  }

  get size() {
    return this.#tabs.size + this.#opening;
  }

  async open(o: TabRequest): Promise<string> {
    this.#opening++;
    try {
      const { targetId } = await this.#chrome.send('Target.createTarget', { url: 'about:blank', newWindow: true });
      const { sessionId } = await this.#chrome.send('Target.attachToTarget', { targetId, flatten: true });
      const tab: Tab = {
        ...o,
        targetId: String(targetId),
        sessionId: String(sessionId),
        seen: Date.now(),
        opened: Date.now(),
      };
      const id = randomBytes(24).toString('base64url');
      this.#tabs.set(id, tab);
      await this.#send(tab, 'Page.enable');
      if (o.url) await this.#send(tab, 'Page.navigate', { url: o.url });
      return id;
    } finally {
      this.#opening--;
    }
  }

  close(id: string) {
    const t = this.#tabs.get(id);
    if (!t) return;
    this.#tabs.delete(id);
    t.link?.close();
    this.#drop(t.targetId);
  }

  /** Closes those nobody uses. */
  tidy() {
    for (const [id, t] of this.#tabs) if (!t.link && Date.now() - t.seen > LONELY_MS) this.close(id);
  }

  /** A call can connect to its own tab only once; the tab closes when the connection does. */
  canLink(id: string): boolean {
    const t = this.#tabs.get(id);
    return !!t && !t.url && !t.link;
  }

  link(id: string, ws: WebSocket) {
    const t = this.#tabs.get(id) as Tab;
    t.link = ws;
    ws.on('close', () => this.close(id));
    ws.on('error', () => ws.terminate());
    ws.on('message', (d) => void this.#relay(t, ws, String(d)));
  }

  async #relay(t: Tab, ws: WebSocket, text: string) {
    let id: number | undefined;
    try {
      const c = checkCommand(text, t.hosts, t.dir);
      id = c.id;
      // Opening a page of its own site again is fine; nothing else is, since the page now has someone else's content.
      if (c.method === 'Page.navigate') delete t.strayed;
      const result = t.strayed ? {} : await this.#send(t, c.method, c.params);
      if (t.strayed) throw new Error(tr`The page went to ${t.strayed}, so the operation was stopped`);
      ws.send(JSON.stringify({ id, result: onlyOwn(c.method, result, t.hosts) }));
    } catch (e) {
      const { message, id: named } = e as Error & { id?: number };
      ws.send(JSON.stringify({ id: id ?? named, error: { message } }));
    }
  }

  // ---- The picture shown to administrators ----

  #person(id: string): Tab {
    const t = this.#tabs.get(id);
    if (!t?.url) throw new Error(tr`The sign-in screen has been closed`);
    t.seen = Date.now();
    return t;
  }

  /** No screenshot can be taken in the instant a page changes; wait a moment and try again. */
  async shot(id: string, tries = 20): Promise<string> {
    const o = { format: 'jpeg', quality: 70, optimizeForSpeed: true };
    const t = this.#person(id);
    try {
      return String((await this.#send(t, 'Page.captureScreenshot', o)).data);
    } catch (e) {
      if (tries <= 0) throw e;
      await new Promise((r) => setTimeout(r, 100));
      return this.shot(id, tries - 1);
    }
  }

  /** Whether the page has changed, which usually means the login worked. Said only once per opening. */
  moved(id: string): boolean {
    const t = this.#person(id);
    const is = t.moved === 'new';
    if (is) t.moved = 'told';
    return is;
  }

  async input(id: string, steps: Step[]) {
    const t = this.#person(id);
    if (steps.some((s) => s.k !== 'move' && s.k !== 'wheel')) t.touched = true;
    const { cssVisualViewport: v } = (await this.#send(t, 'Page.getLayoutMetrics')) as {
      cssVisualViewport: { clientWidth: number; clientHeight: number };
    };
    const part = (n: number | undefined, all: number) => Math.min(1, Math.max(0, Number(n) || 0)) * all;
    for (const s of steps) {
      if (s.w) await new Promise((r) => setTimeout(r, Math.min(Number(s.w) || 0, MAX_WAIT_MS)));
      const at = { x: part(s.x, v.clientWidth), y: part(s.y, v.clientHeight) };
      await this.#step(t, s, at);
    }
  }

  async #step(t: Tab, s: Step, at: { x: number; y: number }) {
    const mouse = (type: string, o: object) => this.#send(t, 'Input.dispatchMouseEvent', { type, ...at, ...o });
    if (s.k === 'down') return mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 });
    if (s.k === 'up') return mouse('mouseReleased', { button: 'left', clickCount: 1 });
    if (s.k === 'move') return mouse('mouseMoved', s.n ? { button: 'left', buttons: 1 } : {});
    if (s.k === 'wheel') return mouse('mouseWheel', { deltaX: 0, deltaY: Number(s.d) || 0 });
    if (s.k === 'text') return this.#send(t, 'Input.insertText', { text: String(s.text ?? '') });
    const key = {
      ...{ key: String(s.key), code: String(s.code), modifiers: Number(s.m) || 0 },
      ...{ windowsVirtualKeyCode: Number(s.n) || 0, ...(s.key === 'Enter' ? { text: '\r' } : {}) },
    };
    await this.#send(t, 'Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    return this.#send(t, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  /**
   * Signs out of a website: deletes its cookies and the data it stored in the browser, and leaves other websites alone.
   */
  async forget(hosts: string[]) {
    for (const [id, t] of this.#tabs) if (t.hosts.some((h) => hosts.includes(h))) this.close(id);
    const id = await this.open({ hosts });
    const t = this.#tabs.get(id) as Tab;
    try {
      const all = onlyOwn('Storage.getCookies', await this.#chrome.send('Storage.getCookies'), hosts);
      const cookies = all.cookies as { name: string; domain: string; path: string; partitionKey?: unknown }[];
      for (const { name, domain, path, partitionKey } of cookies)
        await this.#send(t, 'Network.deleteCookies', { name, domain, path, ...(partitionKey ? { partitionKey } : {}) });
      const names = new Set([...hosts, ...hosts.map((h) => `www.${h}`), ...cookies.map((c) => c.domain)]);
      for (const n of names) {
        const origin = `https://${n.replace(/^\./, '')}`;
        await this.#send(t, 'Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
      }
    } finally {
      this.close(id);
    }
  }

  // ---- What Chrome says ----

  #send = (t: Tab, method: string, params: Record<string, unknown> = {}) =>
    this.#chrome.send(method, params, t.sessionId);

  #drop = (targetId: string) => void this.#chrome.send('Target.closeTarget', { targetId }).catch(() => {});

  #hear({ method, params, sessionId }: ChromeEvent) {
    if (method === 'Target.targetCreated') return this.#created(params.targetInfo as Created);
    const [id, t] = [...this.#tabs].find(([, x]) => x.sessionId === sessionId) ?? [];
    if (!t || !id) return;
    if (method === 'Target.detachedFromTarget' || method === 'Inspector.targetCrashed') return this.close(id);
    if (method === 'Page.windowOpen' && t.url) this.#follow(t, String(params.url));
    if (method === 'Page.frameNavigated' && !t.url) t.strayed = strayedTo(params.frame as Frame, t.hosts) ?? t.strayed;
    if (method === 'Page.frameNavigated' && t.url && !(params.frame as Frame).parentId) this.#move(t);
    if (t.link && !t.strayed) t.link.send(JSON.stringify({ method, params }));
  }

  #move(t: Tab) {
    if (t.touched || Date.now() - t.opened > ARRIVE_MS) t.moved ??= 'new';
  }

  /** A new window would not be visible in the picture, so open it in the original one. */
  #follow(t: Tab, url: string) {
    if (/^https?:/.test(url)) void this.#send(t, 'Page.navigate', { url }).catch(() => {});
  }

  /** Nobody looks after windows a page opens by itself; close them all. */
  #created({ targetId, type, openerId }: Created) {
    if (type === 'page' && openerId) this.#drop(targetId);
  }
}

interface Frame {
  parentId?: string;
  url: string;
}

/**
 * The whole page went to another website. If a page cannot be opened, it stops at Chrome's own error page, which does
 * not count.
 */
function strayedTo({ parentId, url }: Frame, hosts: string[]): string | undefined {
  if (parentId || onSite(url, hosts) || url.startsWith('chrome-error:')) return undefined;
  return (URL.canParse(url) && new URL(url).host) || url.slice(0, 50);
}

interface Created {
  targetId: string;
  type: string;
  openerId?: string;
}
