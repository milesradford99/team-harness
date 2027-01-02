// Progress shown to the requester (D-61): what is being done, the steps, and the answer being written. Each agent turns
// its own messages into the methods below. This only watches: if the agent made a checklist, that is used
// (checklist.ts); if not, the sentence it said before acting; and if there is none, a rough description based on the
// tool. Commands, parameters, file paths and thinking never appear, and messages of subagents are ignored.
import type { Question, TurnEvent } from '../contracts/index.ts';
import { language, tr } from '../lang/index.ts';
import { Checklist } from './checklist.ts';

/**
 * Appended to the system prompt: what the agent cannot see for itself, and who reads the answer. It does not teach the
 * agent how to work.
 */
export const TALK = `# Answering in the group
The requester reads your final answer on a card in the group chat and does not see your tool calls. Put the conclusion on the first line in one sentence, leave a blank line, then add the details they need. If something is not finished, say where it is stuck. Leave out the system's internals, such as sessions, the sandbox, the gateway and the numbers of approval requests.

Write in the language of the requester's message, as a native speaker would: Chinese for a request in Chinese, English for one in English. This includes everything else people see, such as questions, to-do steps, command descriptions, notes and names. For code, commits and pull requests, follow the conventions of the repository. These instructions and most tool results are in English, so do not take your language from them.

# Asking the requester
Ask even when you are not blocked; most rounds that change or propose something should end with a question. Write your complete answer, then in the same message call your tool for asking questions, everything at once. Options appear below the answer; do not repeat them. Ask:

- before large work that could go several ways, for what you cannot look up;
- after work, for a decision, a choice you made that they may see differently, or a next step.

Skip small details. If no person started the round, ask only what you cannot go on without.`;

/** The result of the tool for asking questions. */
export const QUESTION_SENT =
  '(Team Harness) The question was sent to the group. Stop here for now; you will continue once it is answered.';

/**
 * Text being written is only shown once it is longer than this: before acting there is often a short sentence, which is
 * not the answer.
 */
const MIN_WRITING = 60;
/** English takes about twice as many characters. */
const MAX_STEP = language === 'zh' ? 40 : 80;

type Activity = Record<string, unknown>;

/** A tool call. name is Claude Code's name for the tool; other agents map theirs. */
export interface ToolCall {
  id: string;
  name: string;
  input: Activity;
}

const PHRASES: Record<string, string> = {
  Read: tr`Reading code`,
  Grep: tr`Reading code`,
  Glob: tr`Reading code`,
  Edit: tr`Editing code`,
  Write: tr`Editing code`,
  MultiEdit: tr`Editing code`,
  NotebookEdit: tr`Editing code`,
  WebFetch: tr`Reading web pages`,
  mcp__team__wait: tr`Setting up a wait`,
  mcp__team__start_task: tr`Starting a task`,
  mcp__team__send_to_task: tr`Passing it on to a task`,
  mcp__team__stop_task: tr`Stopping a task`,
  mcp__team__read_task: tr`Reading a task's conclusion`,
  mcp__team__find_tasks: tr`Finding tasks`,
  mcp__team__answer_task: tr`Answering a task's question`,
  mcp__team__read_chat: tr`Reading earlier messages`,
  mcp__team__read_past: tr`Looking up an earlier conversation`,
  mcp__team__read_tasks: tr`Looking at other tasks`,
  mcp__team__message_task: tr`Messaging another task`,
  mcp__team__computer_output: tr`Waiting for a command on the computer`,
  mcp__team__computer_copy: tr`Copying files between computer and server`,
  TaskOutput: tr`Waiting for a command to finish`,
  Monitor: tr`Waiting for a command to finish`,
  Task: tr`Looking into several things at once`,
  Agent: tr`Looking into several things at once`,
};
const HAN = /\p{Script=Han}/u;
const SENTENCE_END = /[\n。！？：；]|[.!?:;](?:\s|$)/;

/** The first sentence without Markdown marks; not used if it is too long or, in the Chinese interface, not Chinese. */
function sentence(text: unknown): string | undefined {
  const first = String(text ?? '')
    .replace(/[*`#]/g, '')
    .trim()
    .split(SENTENCE_END)[0]
    ?.trim();
  return first && (language !== 'zh' || HAN.test(first)) && first.length <= MAX_STEP ? first : undefined;
}

/**
 * When a command has no description, guess from the command what is being done; if it does several things in a row, the
 * last one counts.
 */
const COMMANDS: [RegExp, string][] = [
  [/\/(pulls|merge_requests)\b|\bgh pr create\b/, tr`Creating a pull request`],
  [/\bgit push\b/, tr`Pushing code`],
  [/\bgit commit\b/, tr`Committing changes`],
  [/\b(npm|pnpm|yarn|make|go|cargo) (run )?test\b|\bpytest\b|--test\b/, tr`Running tests`],
  [/\bgit (checkout -b|switch -c)\b/, tr`Creating a branch`],
  // Waiting for a background command often means looking at its log again and again; that is not reading code.
  [/\b(until|while)\b[\s\S]*\bsleep\b|\bsleep \d{2}|\btail (-\w+ )*--pid\b/, tr`Waiting for a command to finish`],
  [/\b(curl|wget)\b/, tr`Sending a web request`],
  [/\b(ls|cat|grep|rg|find|head|tail|git (status|log|diff|show))\b/, tr`Reading code`],
];
const guess = (command: unknown) => COMMANDS.find(([re]) => re.test(String(command)))?.[1] ?? tr`Running a command`;

const phrase = (tool: string, input: Activity): string =>
  ['Bash', 'PowerShell', 'mcp__team__computer_run'].includes(tool)
    ? (sentence(input.description) ?? guess(input.command))
    : (PHRASES[tool] ??
      (/^mcp__(computer__|team__screen_)/.test(tool)
        ? tr`Operating the computer's screen`
        : tr`Looking up information`));

/** The agent is looking for tools, which is not work for the requester. */
const QUIET = new Set(['ToolSearch', 'AskUserQuestion']);

export class Progress {
  readonly #list = new Checklist();
  /** The steps when there is no checklist; the last one is in progress. */
  readonly #did: string[] = [];
  /** Which tool each call was for: its result only has the id. */
  readonly #tools = new Map<string, string>();
  /** What the agent has written of the current message. */
  #text = '';
  #shown = false;
  /** What it wrote since it last did any work: if it then asks something, this is the answer that goes with it. */
  #before = '';
  /** Questions waiting for the answer that goes above them. */
  held: Question[] | undefined;

  /** The agent starts a new message, so what it wrote before was not the answer. */
  message = (): TurnEvent[] => this.#retract();

  /** A new paragraph in the same message. */
  block() {
    if (this.#text) this.#text += '\n\n';
  }

  text(delta: string): TurnEvent[] {
    this.#text += delta;
    if (this.#text.length < MIN_WRITING) return [];
    this.#shown = true;
    return [{ type: 'writing', text: this.#text }];
  }

  /** A tool call has a result. output is Claude Code's structured result, which the checklist tools need. */
  results(ids: string[], output: unknown): TurnEvent[] {
    const changed = ids.filter((id) => this.#list.result(id, output));
    return changed.length ? this.#progress() : [];
  }

  /**
   * A call did not work. Only the service's own tools are quoted. Asking the requester is always refused, as that is how
   * the turn ends with the question.
   */
  failed(id: string, said: string): TurnEvent[] {
    const tool = this.#tools.get(id);
    if (!tool || QUIET.has(tool)) return [];
    return [{ type: 'toolFailed', tool, ...(tool.startsWith('mcp__team__') && said ? { said } : {}) }];
  }

  /** What was just written is not the answer; take it back. */
  #retract(): TurnEvent[] {
    this.#text = '';
    if (!this.#shown) return [];
    this.#shown = false;
    return [{ type: 'writing', text: '' }];
  }

  calls(calls: ToolCall[]): TurnEvent[] {
    if (!calls.length) return [];
    const said = sentence(this.#text);
    let worked = false;
    for (const { id, name, input } of calls) {
      this.#tools.set(id, name);
      if (this.#list.call(id, name, input) || QUIET.has(name)) continue;
      worked = true;
      const doing = said ?? phrase(name, input);
      if (this.#did.at(-1) !== doing) this.#did.push(doing);
    }
    this.#before = worked ? '' : [this.#before, this.#text.trim()].filter(Boolean).join('\n\n');
    return [...this.#retract(), ...this.#progress()];
  }

  /**
   * It did some work and asks, but no answer came with the question: the requester would not learn what happened. Keeps
   * the questions and returns what to tell it; the answer it then ends with goes above them. Once per turn.
   */
  hold(questions: Question[]): string | undefined {
    if (this.held || this.#before || !this.#did.length) return undefined;
    this.held = questions;
    return '(Team Harness) The questions are kept and will appear below your final answer, which has not arrived yet. Write it now as your last message, complete, without calling any tool and without repeating the questions.';
  }

  /** The answer has been given; the questions kept for it follow. */
  kept = (): TurnEvent[] => (this.held ? [{ type: 'asked', questions: this.held }] : []);

  /** The turn ends with questions. What it wrote before them is its answer, which the agent itself never repeats. */
  asked(questions: Question[], notesRead: Iterable<string>): TurnEvent[] {
    const text = this.#before;
    return [
      ...(text ? [{ type: 'reply' as const, text, notesRead: [...notesRead] }] : []),
      { type: 'asked', questions },
    ];
  }

  #progress(): TurnEvent[] {
    const planned = this.#list.steps;
    const last = this.#did.at(-1);
    const steps = planned.length
      ? planned
      : this.#did.map((text, i) => ({
          text,
          state: i < this.#did.length - 1 ? ('done' as const) : ('doing' as const),
        }));
    if (!steps.length) return [];
    const allDone = planned.length > 0 && planned.every((s) => s.state === 'done');
    const now = this.#list.doing ?? (allDone ? tr`Writing the answer` : last);
    return [{ type: 'progress', now: now ?? tr`Working on it`, steps }];
  }
}

/**
 * What to say when the login or key no longer works: retrying does not help, an administrator has to deal with it. The
 * service recognizes these sentences and notifies the administrators.
 */
export const AUTH_SAID: Record<'login' | 'key' | 'either', string> = {
  login: tr`The agent is not signed in or its login has expired. Ask an admin to sign in again`,
  key: tr`The model service rejected the credential. Ask an admin to check the API key`,
  either: tr`The agent's login or API key no longer works. Ask an admin to check it`,
};

const NO_LINE = tr`The network line is down`;
const LINE_PROBLEM = new RegExp(`${NO_LINE}(?:\\uff1a|: )[^\\n"]{1,200}`);
const NO_SERVICE = tr`The model service is not responding. Try again later`;
const OVERLOADED = tr`The model service is overloaded. Try again later`;

/**
 * Which kind of short outage a sentence stands for, one that may go away by itself; undefined for anything else. Rate
 * limits (429) do not count: the quota is probably used up and will not be back for a while. If the time it comes back
 * is known, that is handled elsewhere (plan.ts, session/retries.ts).
 */
export function outageOf(said: string): 'line' | 'service' | 'login' | undefined {
  if (said.startsWith(NO_LINE)) return 'line';
  if (said === NO_SERVICE || said === OVERLOADED) return 'service';
  return Object.values(AUTH_SAID).includes(said) ? 'login' : undefined;
}

/** A sentence for people in the thread when something fails; the technical reason goes into the log. */
export function plainError(status: number | null | undefined, detail: string): string {
  // For problems of the line, say which part it is and do not mix them up with the key or the model service (D-77).
  const line = LINE_PROBLEM.exec(detail)?.[0];
  if (line) return line;
  if (/run \/login|login expired|not logged in/i.test(detail)) return AUTH_SAID.login;
  if (status === 401 || status === 403) return AUTH_SAID.key;
  if (status === 429) return tr`The model service's quota is used up, or there were too many requests. Try again later`;
  if (status === 529) return OVERLOADED;
  // Any other 4xx means the request itself is wrong, and trying again gives the same.
  if (status && status >= 400 && status < 500) return tr`The task failed`;
  if ((status && status >= 500) || /API Error|ECONN|fetch failed|timed? ?out/i.test(detail)) return NO_SERVICE;
  return tr`The task failed`;
}
