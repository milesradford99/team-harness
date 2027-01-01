// The entries of a conversation: what was received, said and thought, tool calls and results. All of it was written by
// agents and colleagues, so it is always escaped.
import type { RecordEntry, ToolEntry } from '../../../executor/index.ts';
import { tr } from '../../../lang/index.ts';
import { type Html, html, type Part, trHtml } from '../html.ts';
import { icon } from '../icons.ts';
import { markdown } from '../markdown.ts';
import { firstLine, tag } from './parts.ts';
import { sections } from './received.ts';

/** If a part is too long, keeps the beginning and the end: errors of a command are usually at the end. */
const HEAD = 6000;
const TAIL = 2000;

export const clip = (text: string): string => {
  const rest = text.length - HEAD - TAIL;
  return rest > 0
    ? tr`${text.slice(0, HEAD)}\n\n(${rest} characters in the middle not shown)\n\n${text.slice(-TAIL)}`
    : text;
};

/** A row that can be expanded. id: remembers which ones are open when the page updates itself. */
export const fold = (id: string, kind: string, summary: Part, body: Part, open = false) =>
  html`<details id="${id}" class="${kind}"${open && html` open`}><summary>${icon('right')}${summary}</summary><div>${body}</div></details>`;

/**
 * What it received besides the text of the command: chat, list of tasks, notes. command is the original text, which is
 * already shown separately.
 */
function contextOf(text: string, command: string): string {
  const at = command ? text.lastIndexOf(command) : -1;
  if (at < 0) return text;
  // In the main chat the command is wrapped in a pair of tags (session/front-prompt.ts), which are removed too.
  const before = text.slice(0, at).replace(/<message[^>\n]*>\n$/, '');
  const after = text.slice(at + command.length).replace(/^\s*<\/message>/, '');
  return `${before.trimEnd()}\n\n${after.trim()}`.trim();
}

function received(id: string, text: string, command: string): Html | undefined {
  const context = contextOf(text, command);
  return context ? fold(id, 'quiet', tr`Context it received`, sections(context, clip)) : undefined;
}

type Background = Extract<RecordEntry, { kind: 'background' }>;
const background = (id: string, all: Background[]) =>
  fold(
    id,
    'quiet',
    tr`System prompt and environment`,
    all.map((b, i) => fold(`${id}-${i}`, 'quiet', b.title, html`<pre>${clip(b.text)}</pre>`)),
  );

const isText = (v: unknown): v is string => typeof v === 'string';
/**
 * What is written after the name of a tool in a call: its own description first, then the argument that says most about
 * what it does.
 */
const TELLING = ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'title', 'skill', 'prompt'];
export const about = (input: Record<string, unknown>): string => {
  const key = TELLING.find((k) => isText(input[k]) && input[k]) ?? Object.keys(input).find((k) => isText(input[k]));
  return key ? firstLine(String(input[key])) : '';
};
/**
 * The tools the main chat's agent uses to manage tasks (session/front-guide.ts) and those for working with other tasks
 * (session/task-guide.ts).
 */
const MANAGE: Record<string, string> = {
  start_task: tr`Start a task`,
  send_to_task: tr`Pass on to a task`,
  stop_task: tr`Stop a task`,
  read_task: tr`Read the result of a task`,
  find_tasks: tr`Find tasks`,
  answer_task: tr`Answer for someone`,
  read_chat: tr`Read earlier chat`,
  read_past: tr`Look up an earlier conversation`,
  read_tasks: tr`Look at other tasks`,
  message_task: tr`Send a message to another task`,
};
/** Writes `mcp__x__find` as `x / find`. */
const toolName = (name: string) => MANAGE[name.replace(/^mcp__team__/, '')] ?? name.replace(/^mcp__(.+?)__/, '$1 / ');

const change = (from: unknown, to: unknown) => {
  const side = (kind: string, sign: string, text: string) =>
    text && html`<span class="${kind}">${text.split('\n').map((l) => `${sign} ${l}\n`)}</span>`;
  return html`<pre class="diff">${side('del', '-', clip(String(from ?? '')))}${side('add', '+', clip(String(to ?? '')))}</pre>`;
};

/** Arguments: short ones one per line, long ones as a block; changes to files are shown as a comparison. */
function given({ input }: ToolEntry): Html {
  const { old_string, new_string, edits, ...others } = input;
  const shown = (v: unknown) => (isText(v) ? v : JSON.stringify(v, null, 2));
  const rows = Object.entries(others).map(([k, v]) => {
    const text = shown(v) ?? '';
    const long = text.includes('\n') || text.length > 100 || k === 'command';
    return html`<dt>${k}</dt><dd>${long ? html`<pre>${clip(text)}</pre>` : html`<code>${text}</code>`}</dd>`;
  });
  const parts = Array.isArray(edits) ? (edits as Record<string, unknown>[]) : [];
  return html`${rows.length > 0 && html`<dl>${rows}</dl>`}${new_string !== undefined && change(old_string, new_string)}${parts.map((e) => change(e?.oldText ?? e?.old_string, e?.newText ?? e?.new_string))}`;
}

function tool(id: string, t: ToolEntry, live: boolean): Html {
  const r = t.result;
  const took = r ? Math.round((Date.parse(r.at) - Date.parse(t.at)) / 1000) : 0;
  const state = r ? r.error && tag(tr`Failed`, 'bad') : live ? tag(tr`Running`, 'warn') : tag(tr`No result`);
  const head = html`<b>${toolName(t.name)}</b><span class="arg">${about(t.input)}</span>${state}${took >= 1 && html`<span class="soft small keep">${trHtml`${took}s`}</span>`}`;
  const inside = t.inside?.length
    ? fold(
        `${id}-in`,
        'quiet',
        tr`Record of the subagent`,
        html`<div class="flow">${entries(id, t.inside, '', false)}</div>`,
      )
    : undefined;
  const out =
    r &&
    html`<h5>${tr`Result`}</h5>${r.text.trim() ? html`<pre>${clip(r.text)}</pre>` : html`<p class="soft small">${tr`No output`}</p>`}`;
  return fold(id, 'tool', head, html`${given(t)}${inside}${out}`);
}

/**
 * A part of the record. id is put before the number of each entry; command: the original text of this turn; live: the
 * turn is still running.
 */
export function entries(id: string, list: RecordEntry[], command: string, live: boolean): Part[] {
  const done: Part[] = [];
  let quiet: Background[] = [];
  const flush = (at: string) => {
    if (quiet.length) done.push(background(at, quiet));
    quiet = [];
  };
  for (const [i, e] of list.entries()) {
    const me = `${id}-${i}`;
    if (e.kind === 'background') {
      quiet.push(e);
      continue;
    }
    flush(`${me}-b`);
    if (e.kind === 'received') done.push(received(me, e.text, command));
    else if (e.kind === 'said') done.push(html`<div class="said">${markdown(clip(e.text))}</div>`);
    else if (e.kind === 'tool') done.push(tool(me, e, live));
    else if (e.kind === 'thought')
      done.push(fold(me, 'quiet', tr`Thinking`, html`<blockquote>${clip(e.text)}</blockquote>`));
    else
      done.push(
        fold(
          me,
          'quiet',
          tr`The conversation was too long and the content above was compacted into a summary`,
          html`<blockquote>${clip(e.text)}</blockquote>`,
        ),
      );
  }
  flush(`${id}-b`);
  return done;
}
