// A task: what was asked, the answer and notes, and below them what can be done.
import type { CardForm, CardPanel, InboxItem } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import type { Detail } from '../protocol.ts';
import { now } from './api.ts';
import { type Icon, icon } from './icons.ts';
import { onKey } from './keys.ts';
import { buttonsOf, colorOf, lineOf, rest, signOf } from './list.ts';
import { pillOf, runsPart } from './schedule.ts';
import { canPin, find, isMine, isSchedule, pickedOf, S } from './state.ts';
import { ago, esc, placeOf } from './text.ts';

const word = ({ name, text, own }: Detail['words'][number]) =>
  `<div class="${own ? 'me' : 'me other'}">${own ? '' : `<div class="who">${esc(name)}</div>`}${esc(text)}</div>`;

/** Notes written by the brain, mostly "name: content". */
const FACT = /^(?:([^：]{1,8})：|([^:]{1,24}): )(.+)$/s;
function facts(lines: string[]): string {
  const rows = lines.map((l) => {
    const [, zh, en, value] = FACT.exec(l) ?? [];
    const name = zh ?? en;
    return name && value ? `<div><span>${esc(name)}</span><p>${esc(value)}</p></div>` : `<div><p>${esc(l)}</p></div>`;
  });
  return rows.length ? `<div class="kv">${rows.join('')}</div>` : '';
}

const panel = ({ title, lines }: CardPanel) =>
  `<details><summary>${esc(title)}${icon('next')}</summary><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></details>`;

/** While it is in progress, the steps are listed right away without opening anything. */
const PROCESS = tr`Progress`;
const STEP = { '✓': ['', icon('check')], '●': ['now', '<span class="spin"></span>'], '○': ['todo', ''] } as const;
const steps = (lines: string[]) =>
  `<ul class="steps">${lines
    .map((l) => {
      const mark = l[0];
      if (!mark || !(mark in STEP)) return `<li class="todo"><i></i>${esc(l)}</li>`;
      const [kind, sign] = STEP[mark as '○'];
      return `<li class="${kind}"><i>${sign}</i>${esc(l.slice(2))}</li>`;
    })
    .join('')}</ul>`;

const away = (label: string, url: string, kind = '') =>
  `<a class="b ${kind}" href="${esc(url)}" target="_blank" rel="noopener">${icon('link')}${esc(label)}</a>`;

const isPick = (value: string) => value.startsWith('pick:');

/** The options of a question: the description is written inside the option, and clicking one answers with it. */
function picks(i: InboxItem, lines: string[]): { html: string; rest: string[] } {
  const said = new Map<string, string>();
  const rows = i.buttons
    .filter((b) => isPick(b.value))
    .map(({ label, value }, n) => {
      const line = lines.find((l) => l.startsWith(label) && /^(：|: )/.test(l.slice(label.length)));
      if (line) said.set(line, label);
      const more = line ? `<small>${esc(line.slice(label.length + 1).trim())}</small>` : '';
      const [key, hint] = onKey(n < 9 ? String(n + 1) : '');
      return `<button class="pick" data-press="${esc(value)}" data-id="${i.id}" ${key}>${hint}<span class="grow"><b>${esc(label)}</b>${more}</span>${icon('next')}</button>`;
    });
  return {
    html: rows.length ? `<div class="picks">${rows.join('')}</div>` : '',
    rest: lines.filter((l) => !said.has(l)),
  };
}

/** Several questions, or one where more than one can be chosen: choose first, then submit them all. */
function formPart(i: InboxItem, { fields, submit }: CardForm): string {
  const { picked = {} } = pickedOf(i);
  const title = lineOf(i);
  const all = fields.map((f) => {
    const rows = f.options.map(({ label, value, description }) => {
      const on = !!picked[f.name]?.includes(value);
      const more = description ? `<small>${esc(description)}</small>` : '';
      const data = `data-choose="${esc(value)}" data-field="${esc(f.name)}" data-id="${i.id}" ${f.many ? 'data-many' : ''}`;
      return `<button class="pick" role="${f.many ? 'checkbox' : 'radio'}" aria-checked="${on}" ${data}><span class="grow"><b>${esc(label)}</b>${more}</span><i>${on ? icon('check') : ''}</i></button>`;
    });
    const name = f.label === title ? '' : `<p>${esc(f.label)}</p>`;
    const many = f.many ? `<small class="soft">${tr`More than one can be chosen`}</small>` : '';
    return `<div class="ask" role="${f.many ? 'group' : 'radiogroup'}" aria-label="${esc(f.label)}">${name}${many}<div class="picks">${rows.join('')}</div></div>`;
  });
  const ready = fields.every((f) => picked[f.name]?.length);
  return `${all.join('')}<button class="b go" data-press="${esc(submit.value)}" data-id="${i.id}" ${ready ? '' : 'disabled'}>${esc(submit.label)}</button>`;
}

/** If the first sentence of an answer is short, it is the conclusion and shown larger. */
const lede = (html: string) => html.replace(/^(<div class="md">)?<p>(?=[^<]{1,40}<\/p>)/, '$1<p class="lede">');

function talk(i: InboxItem, d: Detail | undefined): string {
  if (!d) return `<span class="spin" role="status" aria-label="${tr`Loading`}"></span>`;
  if (isSchedule(i)) return `${facts(d.lines) || `<p>${esc(i.line)}</p>`}${runsPart(d)}`;
  // If the name is the very sentence they said, it is not written twice.
  const words = d.words.filter((w, n) => n || !w.own || w.text.trim() !== i.title);
  const { html, rest: others } = picks(i, d.lines);
  // The sentence that needs a decision and the choices are together on a colored background.
  const asks = i.kind === 'answer' || (i.kind === 'failed' && !d.html);
  const key = asks
    ? `<div class="key ${colorOf(i)}"><p>${esc(lineOf(i))}</p>${html}${d.form ? formPart(i, d.form) : ''}</div>`
    : html;
  const doing = i.kind === 'working' ? d.panels.find((p) => p.title === PROCESS) : undefined;
  const said = d.html ? lede(d.html) : asks || doing || i.kind === 'approve' ? '' : `<p>${esc(lineOf(i))}</p>`;
  const answer = `<div id="answer">${said}${key}</div>`;
  const body =
    i.kind === 'approve'
      ? facts(d.lines.filter((l) => l !== tr`From: ${i.place}`)) + (said ? answer : '')
      : answer + facts(others);
  const panels = d.panels
    .filter((p) => p !== doing)
    .map(panel)
    .join('');
  return words.map(word).join('') + (doing ? steps(doing.lines) : '') + body + (panels ? `<div>${panels}</div>` : '');
}

function foot(i: InboxItem, d: Detail | undefined): string {
  const back =
    i.kind === 'later' ? [`<button class="b go" data-press="now" data-id="${i.id}">${tr`Handle it now`}</button>`] : [];
  const change = d?.change ? [away(d.change.label, d.change.url, 'go')] : [];
  const mine = buttonsOf({ ...i, buttons: i.buttons.filter((b) => !isPick(b.value)) }, false);
  const own = [...mine, ...change, ...back];
  const acts = (own.length || !i.link || d?.open ? own : [away(tr`Open in the chat`, i.link)]).join('');
  const hint = isSchedule(i)
    ? tr`Change the time or the content, for example "make it 10 am"`
    : i.kind === 'answer'
      ? tr`Answer directly`
      : isMine(i)
        ? tr`Give the next task`
        : tr`Add something`;
  const say = d?.open
    ? `<form class="say" data-say="${i.id}"><textarea name="text" rows="1" placeholder="${hint}" aria-label="${hint}">${esc(S.drafts.get(i.id) ?? '')}</textarea><button class="send" aria-label="${tr`Send`}">${icon('up')}</button></form>`
    : '';
  return acts || say ? `<div class="foot">${acts ? `<div class="acts">${acts}</div>` : ''}${say}</div>` : '';
}

/** In wide windows the most common ones are right at the top. */
function tools(i: InboxItem): string {
  const tool = (name: string, sign: Icon, data: string, key: string) => {
    const [at, hint] = onKey(key);
    return `<button class="tool" ${data} ${at} title="${name}">${icon(sign)}<span>${name}</span>${hint}</button>`;
  };
  const later = isMine(i) ? tool(tr`Later`, 'clock', `data-later="${i.id}"`, 'h') : '';
  const pin = canPin(i)
    ? tool(i.pinned ? tr`Unpin` : tr`Pin`, 'pin', `data-press="${i.pinned ? 'unpin' : 'pin'}" data-id="${i.id}"`, 'p')
    : '';
  const chat = i.link
    ? `<a class="tool" href="${esc(i.link)}" target="_blank" rel="noopener" title="${tr`Open in the chat`}">${icon('chat')}<span>${tr`Open in the chat`}</span></a>`
    : '';
  return later + pin + chat;
}

export function detailPage(): string {
  const i = find(S.open) ?? S.detail;
  if (!S.open) return S.wide && S.list ? `<div class="page"><div class="empty">${rest()}</div></div>` : '';
  const back = `<button class="i" data-back aria-label="${tr`Back`}">${icon('back')}</button>`;
  const up = S.from ? `<button class="tool" data-back>${icon('back')}${tr`Back to the scheduled task`}</button>` : '';
  if (!i && S.from) return `<div class="page"><div class="bar">${back}</div>${talk({} as InboxItem, undefined)}</div>`;
  if (!i)
    return `<div class="page"><div class="bar">${back}</div><div class="empty"><span class="tile gray">${icon('check')}</span><h2>${tr`This task has changed`}</h2><p>${tr`Go back to the list to see it.`}</p></div></div>`;
  const d = S.detail?.id === i.id ? S.detail : undefined;
  const [at, all] = [(S.flow?.indexOf(i.id) ?? -1) + 1, S.flow?.length ?? 0];
  const flow = at
    ? `<div class="flow"><progress value="${at}" max="${all}"></progress><span>${tr`${at} of ${all}`}</span><button class="link" data-skip>${tr`Skip`}</button></div>`
    : '';
  const more =
    isMine(i) || canPin(i) || i.link
      ? `<button class="i" data-more="${i.id}" aria-label="${tr`More`}">${icon('more')}</button>`
      : '';
  const pill = `<span class="pill ${colorOf(i)}">${signOf(i)}${pillOf(i)}</span>`;
  const head = `<div class="bar">${S.wide ? up + pill + tools(i) : `${back}${pill}<span>${more}</span>`}</div>`;
  const place = [placeOf(i.place), i.often ?? ago(i.at, now())].filter(Boolean).join(' · ');
  return `<div class="page">${head}${flow}<div class="talk"><div class="name"><h2>${esc(i.title)}</h2><p class="soft">${esc(place)}</p></div>${talk(i, d)}</div>${foot(i, d)}</div>`;
}
