// Parts shared by the pages of the admin console: cards, a row of numbers, filters, paging, states. What the setup
// wizard uses too (buttons, forms, checks) is in ../ui.ts.

import { tr } from '../../../lang/index.ts';
import { isPrivate } from '../../../policy/index.ts';
import type { PastTurn, PastUse } from '../../../session/index.ts';
import type { Web } from '../context.ts';
import { historyOf, isGroup, useOf } from '../data.ts';
import { type Html, html, type Part, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { button, face } from '../ui.ts';

/** Contains a table or rows, so there is no space at the sides. */
export const card = (title: Part, body: Part, side?: Part) =>
  html`<section class="card"><header><h2>${title}</h2>${side !== undefined && html`<div class="r">${side}</div>`}</header>${body}</section>`;
/** A block without a title. */
export const block = (...body: Part[]) => html`<section class="card">${body}</section>`;
export const pad = (...body: Part[]) => html`<div class="in">${body}</div>`;
export const cols = (...cards: Part[]) => html`<div class="cols">${cards}</div>`;
/** Empty state: says how things are and, if possible, what to do next. */
export const empty = (title: string, note?: Part, action?: Part) =>
  html`<div class="empty"><b>${title}</b>${note}${action !== undefined && html`<div>${action}</div>`}</div>`;

export interface Stat {
  label: string;
  value: Part;
  note?: Part;
}
export const stats = (list: Stat[]) =>
  html`<dl class="stats">${list.map((s) => html`<div><dt>${s.label}</dt><dd><div class="n">${s.value}</div><div class="soft small">${s.note ?? ''}</div></dd></div>`)}</dl>`;

type Tone = 'ok' | 'warn' | 'bad' | 'off';
export const chip = (tone: Tone, text: string) => html`<span class="chip ${tone}">${text}</span>`;
export const tag = (text: string, tone = '') => html`<span class="tag ${tone}">${text}</span>`;

export const facts = (list: [string, Part][]) =>
  html`<dl class="facts">${list.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;

type Choice = [value: string, text: string];
export const pickOne = (name: string, all: string, choices: Choice[], value: string) =>
  html`<select name="${name}" aria-label="${all}"><option value="">${all}</option>${choices.map(([v, t]) => html`<option value="${v}"${v === value && html` selected`}>${t}</option>`)}</select>`;
/** A row of filters that apply as soon as they are chosen; without the script, with the "Filter" button. */
export const filters = (path: string, ...inputs: Part[]) =>
  html`<form class="bar" action="${path}" data-auto>${inputs}${button(tr`Filter`, 'quiet')}</form>`;
export const search = (name: string, value: string, hint: string) =>
  html`<div class="find">${icon('search')}<input type="search" name="${name}" value="${value}" placeholder="${hint}" aria-label="${hint}"></div>`;
/** Only searches the table on this page. */
export const findIn = (hint: string) =>
  html`<div class="bar"><div class="find">${icon('search')}<input type="search" data-filter="tbody tr" placeholder="${hint}" aria-label="${hint}"></div></div>`;

const PAGE = 50;
export function pageOf<T>(all: T[], q: URLSearchParams): { list: T[]; at: number } {
  const last = Math.max(1, Math.ceil(all.length / PAGE));
  const at = Math.min(last, Math.max(1, Number.parseInt(q.get('page') ?? '1', 10) || 1));
  return { list: all.slice((at - 1) * PAGE, at * PAGE), at };
}
export function pager(path: string, q: URLSearchParams, at: number, total: number): Html {
  const last = Math.max(1, Math.ceil(total / PAGE));
  const to = (n: number, label: string) => {
    const p = new URLSearchParams(q);
    p.set('page', String(n));
    return html`<a class="btn quiet mini" href="${path}?${p.toString()}">${label}</a>`;
  };
  return html`<div class="pager"><span>${trHtml`${total} in total`}</span><span class="r">${last > 1 && trHtml`Page ${at} / ${last}`}${at > 1 && to(at - 1, tr`Previous`)}${at < last && to(at + 1, tr`Next page`)}</span></div>`;
}

export const count = (n: number) => n.toLocaleString('en-US');
export const money = (n: number, currency: string) => `${n.toFixed(2)} ${currency}`.trim();

const STATUS: Record<PastTurn['status'], [Tone, string]> = {
  pending: ['off', tr`Queued`],
  running: ['warn', tr`In progress`],
  held: ['warn', tr`Waiting to be handled`],
  done: ['ok', tr`Done`],
  failed: ['bad', tr`Failed`],
  stopped: ['off', tr`Stopped`],
  interrupted: ['warn', tr`Interrupted`],
  rejected: ['off', tr`Not accepted`],
  joined: ['ok', tr`Merged into a task`],
};
export const STATUSES = Object.entries(STATUS).map(([k, [, text]]): Choice => [k, text]);
export const statusChip = (s: PastTurn['status']) => chip(...(STATUS[s] ?? ['off', s]));

/** How long it took. */
export function lasted(t: PastTurn): string {
  if (!t.endedAt) return t.status === 'running' ? tr`running` : '–';
  const s = Math.round((Date.parse(t.endedAt) - Date.parse(t.startedAt ?? t.createdAt)) / 1000);
  return s < 60 ? tr`${s}s` : tr`${Math.round(s / 60)}m`;
}
/** This turn in the conversation. */
export const toTurn = (t: PastTurn) => `sessions/${t.sessionKey}?turn=${t.id}#t${t.id}`;

export const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 120 ? `${line.slice(0, 120)}…` : line || tr`(no text)`;
};

/** The entry to "look up the reason", on the overview and the members page; for a given person it looks up that one. */
export const whyLink = (who?: string) =>
  html`<a class="btn quiet" href="why${who && `?who=${encodeURIComponent(who)}`}">${tr`Someone cannot use it? Find out why`}</a>`;

/**
 * Names of members and groups, linked to their details. Names can change and repeat, so the number is in the tooltip.
 */
export class Names {
  readonly #of: (key: string) => string;
  /** use: who gave commands, if the page has looked it up already. */
  constructor(w: Web, use?: PastUse[]) {
    const { nameOf } = historyOf(w);
    // Only needed for someone whose name was never remembered.
    let seen: Map<string, string> | undefined;
    this.#of = (key) => {
      const name = nameOf(key);
      if (name !== key) return name;
      // Newest first, and the newest name counts.
      seen ??= new Map((use ?? useOf(w)).map((u) => [u.person, u.name] as const).reverse());
      return seen.get(key) ?? key;
    };
  }
  of = (key: string) => this.#of(key);
  link = (key: string): Html | string => {
    const [where, id] = isGroup(key) ? ['groups', key] : ['people', key];
    if (!/^[a-z][\w-]*:/.test(key)) return key;
    // Private chats have no page of their own and open the records of that chat.
    if (isPrivate(key))
      return html`<a class="keep" href="sessions?group=${encodeURIComponent(key)}">${this.#of(key)}</a>`;
    // Someone typing commands on the machine is not a member.
    if (key.startsWith('cli:'))
      return html`<span class="keep">${key.slice(4)}<span class="soft">${tr` (this machine)`}</span></span>`;
    return html`<a class="keep" title="${key}" href="${where}/${encodeURIComponent(id)}">${this.#of(key)}</a>`;
  };
  /** A member with an avatar. */
  person = (key: string): Html => html`<div class="who">${face(this.#of(key), 's')}${this.link(key)}</div>`;
  /** As written in the relations: user:, group:, role:, res:, set:, job: (D-103). */
  thing = (key: string): Html | string => {
    if (key === 'set:business') return tr`all business repositories`;
    if (key === 'set:all') return tr`all repositories`;
    if (key.startsWith('res:tools/')) {
      const name = key.slice('res:tools/'.length);
      return html`<a href="tools/${name.split('/')[0]}">${trHtml`the tool ${name}`}</a>`;
    }
    if (key.startsWith('bot:')) return tr`the bot "${this.of(key)}"`;
    if (key.startsWith('job:'))
      return html`<a href="schedules/${Number.parseInt(key.slice('job:'.length), 10)}">${trHtml`the scheduled task "${this.of(key)}"`}</a>`;
    const [, kind, rest = ''] = /^(user|group|res|role):(.*)$/.exec(key) ?? [];
    if (kind === 'res') return html`<a href="repos/${encodeURIComponent(rest)}">${rest}</a>`;
    if (kind === 'role') return tr`the role ${rest}`;
    return kind ? this.link(rest) : key;
  };
}
