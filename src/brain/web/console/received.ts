// Splits the tags the service puts into what the agent receives (session/front-prompt.ts) into parts with titles, so
// people do not see tags.

import { tr } from '../../../lang/index.ts';
import { type Html, html, type Part, trHtml } from '../html.ts';
import { markdown } from '../markdown.ts';

const BLOCK =
  /<(recent_chat|tasks|task_changes|other_tasks|quoted|note|message|task_question|task_update|task_message)([^>\n]*)>\n([\s\S]*?)\n<\/\1>/g;
const TASK = /<task ([^>\n]*?)(?: \/>|>\n([\s\S]*?)\n<\/task>)/g;
const ROUND = /<task_round ([^>\n]*?)(?: \/>|>\n([\s\S]*?)\n<\/task_round>)/g;
const TITLES: Record<string, string> = {
  recent_chat: tr`Recent chat`,
  tasks: tr`List of tasks`,
  task_changes: tr`Changes of the tasks`,
  other_tasks: tr`Other tasks in this chat`,
  quoted: tr`Quoted message`,
  note: tr`Notes of the main chat's agent`,
  message: tr`Message`,
  task_question: tr`Question from a task`,
  task_update: tr`Result of a task`,
  task_message: tr`Message from another task`,
};

const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? '';
const part = (title: Part, body: Part) => html`<section><h5>${title}</h5>${body}</section>`;

function taskList(text: string): Html {
  const all = [...text.matchAll(TASK)];
  if (!all.length) return html`<p class="soft small">${tr`No tasks`}</p>`;
  return html`<ul class="tasks">${all.map(([, a = '', body]) => {
    const head = html`${attr(a, 'title')}<span class="soft">${attr(a, 'status')}</span>`;
    return html`<li>${body ? html`<details><summary>${head}</summary>${markdown(body)}</details>` : html`<div>${head}</div>`}</li>`;
  })}</ul>`;
}

/**
 * Changes of the tasks: which task, how it was started, and its state before and after. There may be a sentence in
 * front about turns that are not listed.
 */
function changeList(text: string, clip: (text: string) => string): Html {
  const gap = text.slice(0, Math.max(0, text.indexOf('<task_round '))).trim();
  const items = [...text.matchAll(ROUND)].map(([, a = '', body]) => {
    const status = [attr(a, 'before'), attr(a, 'status')].filter(Boolean).join(' → ');
    const head = html`${attr(a, 'title')}<span class="soft">${trHtml`${attr(a, 'from')}, ${status}`}</span>`;
    return html`<li>${body ? html`<details><summary>${head}</summary>${markdown(clip(body))}</details>` : html`<div>${head}</div>`}</li>`;
  });
  return html`${gap && html`<p class="soft small">${gap}</p>`}<ul class="tasks">${items}</ul>`;
}

const bodyOf = (name: string, body: string, clip: (text: string) => string): Html => {
  if (name === 'task_changes') return changeList(body, clip);
  return name.endsWith('tasks') ? taskList(body) : markdown(clip(body));
};

/** clip shortens a part that is too long. */
export function sections(text: string, clip: (text: string) => string): Html {
  const done: Html[] = [];
  const plain = (t: string) => t.trim() && done.push(part(tr`Notes`, markdown(clip(t.trim()))));
  let at = 0;
  for (const m of text.matchAll(BLOCK)) {
    const [all, name = '', attrs = '', body = ''] = m;
    plain(text.slice(at, m.index));
    const from = attr(attrs, name === 'task_message' ? 'title' : 'from');
    const title = html`${TITLES[name] ?? name}${from && name !== 'note' && trHtml`, from ${from}`}`;
    done.push(part(title, bodyOf(name, body, clip)));
    at = m.index + all.length;
  }
  plain(text.slice(at));
  return html`<div class="ctx">${done}</div>`;
}
