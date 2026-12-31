// Controls shared by the wizard and the admin console: cards, results of checks, forms, buttons, copying, messages. The
// styles are in theme.ts.
import type { Check } from '../../config/index.ts';
import { tr } from '../../lang/index.ts';
import { type Html, html, type Part } from './html.ts';
import { icon } from './icons.ts';

export const sheet = (...body: Part[]) => html`<section class="card"><div class="in">${body}</div></section>`;

/** The title of each step of the wizard, with at most one sentence below it. */
export const head = (title: string, lead?: Part) =>
  html`<h1>${title}</h1>${lead !== undefined && html`<p class="lead">${lead}</p>`}`;

/** Content that is folded by default. */
export const more = (title: string, ...body: Part[]) =>
  html`<details><summary>${icon('right')}${title}</summary><div>${body}</div></details>`;

export const out = (href: string, text: Part, kind = '') =>
  html`<a class="${kind}" href="${href}" target="_blank" rel="noopener">${text}</a>`;

type Mark = 'ok' | 'warn' | 'bad' | 'wait';
const MARKS: Record<Mark, string> = { ok: tr`Fine`, warn: tr`Note`, bad: tr`Problem`, wait: tr`Not ready` };
const lamp = (m: Mark) => html`<span class="mark ${m}">${icon(m)}<span class="vh">${MARKS[m]}</span></span>`;

/** A message: the result of an action, or something to pay attention to. */
export const alert = (kind: 'ok' | 'warn' | 'bad', text: Part, action?: Part) =>
  html`<div class="say ${kind}" role="${kind === 'ok' ? 'status' : 'alert'}">${icon(kind)}<div>${text}</div>${action !== undefined && html`<div class="r">${action}</div>`}</div>`;

export const rows = (items: Html[]) => html`<ul class="rows">${items}</ul>`;
/** A row: the status first, the title and note in the middle, the actions at the end. */
export const row = (o: { lamp?: Mark; title: Part; note?: Part; action?: Part }) =>
  html`<li>${o.lamp && lamp(o.lamp)}<div class="grow">${o.title}${o.note !== undefined && o.note !== '' && html`<div class="soft small">${o.note}</div>`}</div>${o.action !== undefined && html`<div class="r">${o.action}</div>`}</li>`;

export const copy = (text: string) =>
  html`<div class="copy"><code>${text}</code><button type="button" class="btn quiet mini" data-copy="${text}">${tr`Copy`}</button></div>`;

/** The first character of the name as the avatar. */
export const face = (name: string, kind = '') =>
  html`<span class="face ${kind}" aria-hidden="true">${[...name][0]?.toUpperCase() ?? ''}</span>`;

/**
 * The results of checks, those that need attention first. Items that can be repaired with one click show no command, as
 * repairBox handles them together;
 * handle: in the admin console, gives each item a button for handling it (console/fix.ts) instead of saying "run
 * team-harness". The others say how to do it, and a single command can be copied right there.
 */
export function checks(list: Check[], handle?: (c: Check) => Html | undefined): Html {
  const lampOf = { ok: 'ok', warn: 'warn', fail: 'bad' } as const;
  const isCommand = (s: string) => /^(sudo|npm|team-harness) /.test(s);
  const one = (c: Check) => {
    const action = c.level === 'ok' ? undefined : handle?.(c);
    const note =
      c.repair || (action && /(^|运行 |通过 |run |with |through )team-harness/i.test(c.fix ?? '')) ? undefined : c.fix;
    return row({
      lamp: lampOf[c.level],
      title: c.text,
      ...(note ? { note: isCommand(note) ? copy(note) : note } : {}),
      ...(action ? { action } : {}),
    });
  };
  return rows([...list].sort((a, b) => Number(a.level === 'ok') - Number(b.level === 'ok')).map(one));
}

export interface FieldOptions {
  hint?: Part;
  value?: string | undefined;
  placeholder?: string;
  /** Credentials: not shown, and the browser must not save them either. */
  secret?: boolean;
  required?: boolean;
  type?: string;
  /** Choose one, or type your own. */
  choices?: string[];
}

export const field = (name: string, label: string, o: FieldOptions = {}) =>
  html`<label class="f">${label}<input name="${name}" type="${o.secret ? 'password' : (o.type ?? 'text')}" value="${o.value ?? ''}" placeholder="${o.placeholder ?? ''}" autocomplete="${o.secret ? 'new-password' : 'off'}" spellcheck="false"${o.required && html` required`}${o.choices && html` list="${name}-list"`}>${o.choices && html`<datalist id="${name}-list">${o.choices.map((c) => html`<option value="${c}">`)}</datalist>`}${o.hint !== undefined && html`<span class="hint">${o.hint}</span>`}</label>`;

/** A list with one item per line. */
export const area = (name: string, label: string, o: Pick<FieldOptions, 'hint' | 'value'> = {}) =>
  html`<label class="f">${label}<textarea name="${name}" rows="8" autocomplete="off" spellcheck="false">${o.value ?? ''}</textarea>${o.hint !== undefined && html`<span class="hint">${o.hint}</span>`}</label>`;

export const select = (name: string, label: string, options: [string, string][], value = '') =>
  html`<label class="f">${label}<select name="${name}">${options.map(([v, text]) => html`<option value="${v}"${v === value && html` selected`}>${text}</option>`)}</select></label>`;

/**
 * The text on the button is a node of its own, so the script only touches that when changing it to what is being done.
 */
export const button = (label: string, kind = '', name?: string, value?: string) =>
  html`<button class="btn ${kind}"${name !== undefined && html` name="${name}" value="${value ?? '1'}"`}>${label}</button>`;

/** A form handled by this site. busy is what the button says after it is pressed. */
export const form = (action: string, busy: string, ...body: Part[]) =>
  html`<form method="post" action="do/${action}" data-live data-busy="${busy}">${body}</form>`;

const hidden = (fields: Record<string, string>) =>
  Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);

/** A form with nothing but a button, inside a row. */
export const press = (
  action: string,
  label: string,
  o: { busy?: string; kind?: string; with?: Record<string, string> } = {},
) =>
  html`<form class="in-line" method="post" action="do/${action}" data-live data-busy="${o.busy ?? tr`Working on it`}">${hidden(o.with ?? {})}${button(label, o.kind ?? '')}</form>`;

/**
 * A menu shown only when opened, floating above the page without stretching the table. trigger is what the button looks
 * like; fit: the table does not turn into cards in narrow windows.
 */
export function menu(id: string, label: string, text: Part, body: Part, trigger = 'cell'): Html {
  const mark = trigger.startsWith('cell') && icon('down');
  return html`<button type="button" class="${trigger}" popovertarget="${id}" aria-label="${label}"><span>${text}</span>${mark}</button><div class="menu-box" id="${id}" popover>${body}</div>`;
}

/** An item in a menu that acts with one click. note says what it leads to. */
export const item = (
  action: string,
  title: string,
  note: string,
  fields: Record<string, string>,
  busy = tr`Working on it`,
) => form(action, busy, hidden(fields), html`<button class="it"><span>${title}<small>${note}</small></span></button>`);

/** Something in a menu whose effects should be read before clicking. */
export const confirm = (warning: string, action: Html) =>
  html`<p class="tip">${warning}</p><div class="end">${action}</div>`;

/** What is hard to undo is opened first to read the effects before clicking. */
export const careful = (label: string, warning: string, action: Html) =>
  html`<details class="careful"><summary>${label}${icon('right')}</summary><div class="small">${warning}<div class="end">${action}</div></div></details>`;

export const next = (href: string, label: string) =>
  html`<div class="end onward"><a class="btn" href="${href}">${label}</a></div>`;
/** A less important entry at the very bottom of the page. */
export const aside = (...links: Part[]) => html`<div class="aside">${links}</div>`;

/**
 * Waiting: the script asks every now and then, and the whole page goes on when it is done. patience is how many more
 * times it waits while it cannot connect.
 */
export const poll = (part: string, now: Part, every = 2000, patience = 0) =>
  html`<div data-poll="part/${part}" data-every="${every}"${patience > 0 && html` data-patience="${patience}"`} aria-live="polite">${now}</div>`;
/**
 * A page where something is changing: asks every now and then and replaces the whole page if it changed, but not while
 * a menu is open or a form is being filled in.
 */
export const renew = (part: string) => html`<div data-poll="part/${part}" data-every="2000" data-quiet></div>`;
export const later = (part: string, wait: string) =>
  html`<div data-load="part/${part}"><p class="wait busy">${wait}</p></div>`;
/** What is being done, in a box: in the same place as the message after it is done. */
export const working = (text: string) => html`<div class="say doing"><p class="wait busy">${text}</p></div>`;
export const waiting = (text: string) => html`<p class="wait busy">${text}</p>`;
