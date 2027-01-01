// What Antigravity says during a turn (ACP's session/update): progress, the final answer, questions and usage, put into
// common terms (D-92).
import type { Question, TurnEvent } from '../contracts/index.ts';
import type { TurnJob } from './agent.ts';
import { troubleIn } from './antigravity-cli.ts';
import { noteContext } from './context-size.ts';
import { noteReads } from './note-reads.ts';
import { Progress } from './progress.ts';
import { str } from './record-types.ts';
import type { ModelSpend } from './sdk-usage.ts';
import { claudeName, SERVER } from './turn-tools.ts';

type Input = Record<string, unknown>;

/** Progress and credits go by Claude Code's tool names; with the names mapped, they can be shared. */
const TOOLS: Record<string, string> = {
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  search_web: 'WebFetch',
  invoke_subagent: 'Agent',
  swarm: 'Agent',
  ask_question: 'AskUserQuestion',
  // Finding tools, passing its own messages and looking at background commands are not work for the requester.
  manage_task: 'ToolSearch',
  send_message: 'ToolSearch',
  list_resources: 'ToolSearch',
  read_resource: 'ToolSearch',
};
const FOUND: Record<string, string> = { find_files: 'Glob', search_text: 'Grep' };

function toolCall(name: string, args: Input): { name: string; input: Input } {
  if (name === 'run_command') {
    return { name: 'Bash', input: { command: args.CommandLine, description: args.toolSummary } };
  }
  if (name === 'update_steps') {
    const steps = Array.isArray(args.steps) ? (args.steps as Input[]) : [];
    const state = (s: unknown) => (s === 'pending' || s === 'in_progress' ? s : 'completed');
    return { name: 'TodoWrite', input: { todos: steps.map((s) => ({ content: s.title, status: state(s.status) })) } };
  }
  if (name === 'call_mcp_tool' && args.ServerName === SERVER) {
    const tool = str(args.ToolName);
    return { name: FOUND[tool] ?? claudeName(tool), input: (args.Arguments ?? {}) as Input };
  }
  return { name: TOOLS[name] ?? name, input: args };
}

/** Options in its question tool are only a sentence each. */
function questionsOf({ questions }: Input): Question[] {
  return (Array.isArray(questions) ? (questions as Input[]) : [])
    .filter((q) => str(q.question))
    .map((q) => ({
      question: str(q.question),
      options: (Array.isArray(q.options) ? q.options : []).map((o) => ({ label: String(o) })),
      ...(q.is_multi_select === true ? { multiSelect: true } : {}),
    }));
}

interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
}
const NONE: TurnUsage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };

/** What it says during a turn: progress, the final answer and usage. */
export class Listener {
  readonly #progress = new Progress();
  readonly #job: TurnJob;
  readonly #emit: (e: TurnEvent[]) => void;
  readonly notesRead = new Set<string>();
  readonly spent: ModelSpend[] = [];
  model = '';
  /** The last answer. */
  last = { id: '', text: '' };
  /** It did nothing after the last message, so that is a complete answer. */
  #answered = false;
  /**
   * The sentence that reports an error, though it may also be an answer that starts with the same marker; see #say. If
   * it goes on talking afterwards, its own retry worked.
   */
  trouble: string | undefined;
  /** Text of the last message that has not been handed on for display yet. */
  #held = '';
  asked: Question[] | undefined;
  #asking: Question[] = [];
  #used = NONE;
  /** Added messages that were given to it but not read yet. */
  readonly #given = new Set<string>();
  /** Something was added during this turn. */
  #added = false;

  constructor(job: TurnJob, emit: (e: TurnEvent[]) => void) {
    this.#job = job;
    this.#emit = emit;
  }

  update(u: Input) {
    if (u.sessionUpdate === 'agent_message_chunk') this.#say(str(u.messageId), str((u.content as Input)?.text));
    else if (u.sessionUpdate === 'tool_call') this.#call(str(u.toolCallId), str(u.name), (u.args ?? {}) as Input);
    else if (u.sessionUpdate === 'usage_update') {
      this.#count((u._meta as { antigravity?: { turnUsage?: TurnUsage } } | undefined)?.antigravity?.turnUsage);
    }
  }

  /** Another added message was given to it. */
  give(id: string) {
    this.#given.add(id);
    this.#added = true;
  }

  /**
   * The previous answer ended early. If it then starts a new message or does something, it has read the added message.
   */
  #heard() {
    for (const id of this.#given) this.#emit([...this.#job.additions.read((a) => a.id === id)]);
    this.#given.clear();
  }

  /**
   * The question before the added message has been answered: hand that over first, or the next answer would replace it.
   */
  #keep() {
    const { text } = this.last;
    if (!this.#added || !this.#answered || this.trouble || !text.trim()) return;
    this.#emit([{ type: 'reply', text, notesRead: [...this.notesRead] }]);
  }

  /**
   * Errors are mixed in with the answers, each a message of its own, sent in one piece with a newline before and after
   * (antigravity-cli.ts). Should an answer look the same, more text or usage normally follows, and only then does it
   * count as an answer. Usage alone is not enough: it sometimes arrives before the answer (seen in 1.6.4).
   */
  #say(id: string, text: string) {
    const fresh = id !== this.last.id;
    if (fresh) {
      this.#keep();
      this.last = { id, text: '' };
      this.#held = '';
      this.#emit(this.#progress.message());
    }
    this.#answered = true;
    const more = this.last.text ? text : text.trimStart();
    this.last.text += more;
    this.#held += more;
    const doubted = this.trouble !== undefined;
    this.trouble = fresh ? troubleIn(text) : undefined;
    if (this.trouble) return;
    if (fresh || doubted) this.#trust();
    else this.#show();
  }

  /** The last message is certainly its own words, not an error. */
  #trust() {
    this.trouble = undefined;
    this.#heard();
    this.#show();
  }

  #show() {
    if (this.#held) this.#emit(this.#progress.text(this.#held));
    this.#held = '';
  }

  #call(id: string, tool: string, args: Input) {
    if (this.trouble) this.last.text = '';
    this.trouble = undefined;
    this.#answered = false;
    this.#heard();
    if (tool === 'ask_question') this.#asking = questionsOf(args);
    const { name, input } = toolCall(tool, args);
    noteReads(
      name,
      input,
      (this.#job.req.workspace?.notes ?? []).map((f) => f.path),
      this.notesRead,
    );
    this.#emit(this.#progress.calls([{ id, name, input }]));
  }

  /**
   * It reports the total for this message so far, once after each request. The difference from the last report is what
   * this request used.
   */
  #count(now: TurnUsage | undefined) {
    if (!now) return;
    if (this.trouble) this.#trust();
    const old = this.#used;
    this.#used = now;
    const of = (k: keyof TurnUsage) => Math.max(0, (now[k] ?? 0) - (old[k] ?? 0));
    const [input, output] = [of('inputTokens'), of('outputTokens')];
    if (!input && !output) return;
    const cached = { cacheRead: of('cachedReadTokens'), cacheCreation: of('cachedWriteTokens') };
    noteContext(this.#job.paths, { input, ...cached });
    this.spent.push({ model: this.model, input, output, ...cached, searches: 0, costUsd: 0 });
  }

  questions = (asked: Question[]): TurnEvent[] => this.#progress.asked(asked, this.notesRead);

  /** The message has been answered, so the total starts over. */
  answered() {
    this.#used = NONE;
  }

  /**
   * A form was opened. Questions go to the group; nobody can fill in others, such as one from an MCP server on the
   * machine, so they count as canceled. Returns whether it was a question.
   */
  form(): boolean {
    if (!this.#asking.length) return false;
    this.asked = this.#asking;
    return true;
  }
}
