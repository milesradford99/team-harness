// Passes messages to Claude Code: first the command of this turn, then whatever is added along the way (D-70). The
// official name is streaming input,
// https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode
import { randomUUID } from 'node:crypto';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TurnEvent } from '../contracts/index.ts';
import type { Additions } from './additions.ts';

const say = (content: string, uuid: string = randomUUID()): SDKUserMessage => ({
  type: 'user',
  uuid: uuid as ReturnType<typeof randomUUID>,
  message: { role: 'user', content },
  parent_tool_use_id: null,
});

/** Makes Claude Code send back each message as it reads it; the ID tells which one it was. */
export const ECHO = { 'replay-user-messages': null };

export class ClaudeInput {
  readonly #additions: Additions;
  readonly #queue: SDKUserMessage[] = [];
  #more = Promise.withResolvers<void>();
  #ended = false;
  /** It has given a result and nothing new was sent after that. */
  #answered = false;
  /**
   * Commands and subagents still running in the background, each with a short description: the agent goes on when they
   * finish.
   */
  #background: string[] = [];
  /** It has done nothing since giving a result. */
  #quiet = false;
  /** What it was waiting for in the last report. */
  #told = '';

  constructor(prompt: string, additions: Additions) {
    this.#additions = additions;
    this.#queue.push(say(prompt));
    additions.open((a) => {
      this.#answered = false;
      this.#quiet = false;
      this.#queue.push(say(a.text, a.id));
      this.#more.resolve();
    });
  }

  /** The input given to the SDK. After it ends, the SDK waits for work in progress before closing the process. */
  async *messages(): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      yield* this.#queue.splice(0);
      if (this.#ended) return;
      await this.#more.promise;
      this.#more = Promise.withResolvers();
    }
  }

  /**
   * Looks at every message: reports added messages that were read, and wraps up when everything has been said; anything
   * later is left for the next turn.
   */
  *watch(m: SDKMessage): Generator<TurnEvent> {
    if (m.type === 'user' && m.uuid) yield* this.#additions.read((a) => a.id === m.uuid);
    // ambient ones are monitors that are always on. They do not count as work, so do not wait for them.
    if (m.type === 'system' && m.subtype === 'background_tasks_changed')
      this.#background = m.tasks.filter((t) => !t.ambient).map((t) => t.description);
    if (m.type === 'result') this.#answered = this.#quiet = true;
    // What a subagent says does not mean the agent itself is active again.
    if ((m.type === 'assistant' || m.type === 'stream_event') && !m.parent_tool_use_id) this.#quiet = false;
    const left = this.#quiet ? this.#background : [];
    if (this.#told !== left.join('\n')) {
      this.#told = left.join('\n');
      yield { type: 'background', tasks: left };
    }
    if (this.#answered && !this.#background.length && !this.#additions.waiting) this.end();
  }

  end() {
    this.#additions.close();
    this.#ended = true;
    this.#more.resolve();
  }
}
