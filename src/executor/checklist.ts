// The checklist an agent makes itself (D-61). This only looks at what it writes when calling its checklist tool; it is
// not asked to make one, and its tools are not turned on or off for this. Which checklist tool Claude Code has depends
// on the model: TaskCreate and TaskUpdate change one item at a time, TodoWrite gives the whole list every time, and
// some models have neither.
import type { Step } from '../contracts/index.ts';

type Input = Record<string, unknown>;
interface Item {
  text: string;
  /** How to put it while it is being done. */
  doing: string;
  state: Step['state'];
}

const STATES: Record<string, Step['state']> = { completed: 'done', in_progress: 'doing' };
const stateOf = (status: unknown): Step['state'] => STATES[String(status)] ?? 'todo';

export class Checklist {
  #items = new Map<string, Item>();
  /** The number from TaskCreate is only in the tool result: call ID → item. */
  readonly #creating = new Map<string, Item>();

  /** Looks at a tool call; returns true for a checklist tool. */
  call(id: string, name: string, input: Input): boolean {
    if (name === 'TodoWrite') {
      const todos = Array.isArray(input.todos) ? (input.todos as Input[]) : [];
      this.#items = new Map(todos.map((t, i) => [`${i}`, item(t.content, t.activeForm, t.status)]));
    } else if (name === 'TaskCreate') {
      this.#creating.set(id, item(input.subject, input.activeForm, 'pending'));
    } else if (name === 'TaskUpdate') {
      this.#change(String(input.taskId), input);
    }
    return /^(TodoWrite|Task(Create|Update|Get|List))$/.test(name);
  }

  #change(id: string, input: Input) {
    const old = this.#items.get(id);
    if (!old) return;
    if (input.status === 'deleted') {
      this.#items.delete(id);
      return;
    }
    const text = String(input.subject ?? old.text);
    const doing = String(input.activeForm ?? (input.subject ? text : old.doing));
    this.#items.set(id, { text, doing, state: input.status ? stateOf(input.status) : old.state });
  }

  /** A tool result: once a new item has a number, it joins the list. Returns whether the list changed. */
  result(callId: string, output: unknown): boolean {
    const made = this.#creating.get(callId);
    const id = (output as { task?: { id?: string } } | undefined)?.task?.id;
    this.#creating.delete(callId);
    if (!made || !id) return false;
    this.#items.set(id, made);
    return true;
  }

  get steps(): Step[] {
    return [...this.#items.values()].map(({ text, state }) => ({ text, state }));
  }

  /** How to put the item being done. */
  get doing(): string | undefined {
    return [...this.#items.values()].find((i) => i.state === 'doing')?.doing;
  }
}

const item = (text: unknown, doing: unknown, status: unknown): Item => ({
  text: String(text ?? ''),
  doing: String(doing || text || ''),
  state: stateOf(status),
});
