// What a call may do in the browser (D-93, INV-21): only the listed commands, only visiting and reading its own
// websites, and only uploading files that came with the command.
import { timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { tr } from '../lang/index.ts';

/**
 * What OpenCLI really uses. Nothing that starts with Target or Browser: those reach other tabs and the whole browser.
 */
const ALLOWED = new Set([
  ...['enable', 'evaluate', 'callFunctionOn', 'releaseObject'].map((m) => `Runtime.${m}`),
  ...['enable', 'navigate', 'handleJavaScriptDialog', 'getFrameTree', 'getLayoutMetrics'].map((m) => `Page.${m}`),
  ...['addScriptToEvaluateOnNewDocument', 'createIsolatedWorld', 'captureScreenshot'].map((m) => `Page.${m}`),
  ...['dispatchKeyEvent', 'dispatchMouseEvent', 'insertText'].map((m) => `Input.${m}`),
  ...['setDeviceMetricsOverride', 'clearDeviceMetricsOverride'].map((m) => `Emulation.${m}`),
  ...['enable', 'getDocument', 'querySelector', 'querySelectorAll', 'describeNode'].map((m) => `DOM.${m}`),
  ...['resolveNode', 'focus', 'getBoxModel', 'getContentQuads', 'getFrameOwner'].map((m) => `DOM.${m}`),
  ...['setFileInputFiles', 'scrollIntoViewIfNeeded'].map((m) => `DOM.${m}`),
  ...['enable', 'disable', 'getCookies', 'getResponseBody', 'getRequestPostData'].map((m) => `Network.${m}`),
  'Storage.getCookies',
  'Accessibility.enable',
  'Accessibility.getFullAXTree',
]);

export interface Command {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

const under = (host: string, sites: string[]) => sites.some((s) => host === s || host.endsWith(`.${s}`));

/** Whether the request header carries the keeper's secret. */
export function knows(authorization: string | undefined, secret: string): boolean {
  const [a, b] = [Buffer.from(authorization ?? ''), Buffer.from(`Bearer ${secret}`)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether the URL belongs to one of these websites; subdomains count. */
export function onSite(url: string, sites: string[]): boolean {
  if (url === 'about:blank') return true;
  const u = URL.canParse(url) ? new URL(url) : undefined;
  return u?.protocol === 'https:' && under(u.hostname, sites);
}

/**
 * Reads a command; throws an explanation if it makes no sense or is not allowed. dir: where the files that came with
 * the command are.
 */
export function checkCommand(text: string, sites: string[], dir: string | undefined): Command {
  const m = JSON.parse(text) as Partial<Command> & { sessionId?: unknown };
  const { id, method = '', params = {} } = m;
  if (typeof id !== 'number') throw new Error(tr`The command has no ID`);
  const no = (why: string) => Object.assign(new Error(why), { id });
  // One with a sessionId is meant for another tab.
  if (!ALLOWED.has(method) || m.sessionId !== undefined) throw no(tr`${method} is not allowed`);
  if (method === 'Page.navigate' && !onSite(String(params.url), sites))
    throw no(tr`Only pages of ${sites.join(tr`, `)} can be opened, not ${String(params.url).slice(0, 200)}`);
  if (method === 'DOM.setFileInputFiles') {
    const files = Array.isArray(params.files) ? params.files.map(String) : [];
    if (!files.every((f) => dir && inside(f, dir))) throw no(tr`Only files that came with the command can be uploaded`);
  }
  return { id, method, params };
}

function inside(file: string, dir: string): boolean {
  try {
    return realpathSync(file).startsWith(realpathSync(dir) + sep);
  } catch {
    return false;
  }
}

/** Removes other websites' cookies from Chrome's answer. */
export function onlyOwn(method: string, result: Record<string, unknown>, sites: string[]): Record<string, unknown> {
  if (!method.endsWith('.getCookies')) return result;
  const cookies = (result.cookies ?? []) as { domain: string }[];
  return { cookies: cookies.filter((c) => under(c.domain.replace(/^\./, ''), sites)) };
}
