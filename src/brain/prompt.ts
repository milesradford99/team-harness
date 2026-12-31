// Asks questions in the terminal. Credentials are not echoed; answers can also come from a pipe (one per line), for
// scripts and tests.
import { createInterface, type Interface } from 'node:readline';
import { Writable } from 'node:stream';
import { tr } from '../lang/index.ts';

export class Prompt {
  readonly #rl: Interface;
  readonly #lines: string[] = [];
  #waiting: { resolve: (line: string) => void; reject: (e: Error) => void } | undefined;
  #closed = false;
  #muted = false;

  constructor(input: NodeJS.ReadStream = process.stdin) {
    const echo = new Writable({
      write: (chunk, _, done) => {
        if (!this.#muted) process.stdout.write(chunk);
        done();
      },
    });
    this.#rl = createInterface({ input, output: echo, terminal: input.isTTY === true });
    this.#rl.on('line', (line) => {
      const w = this.#waiting;
      this.#waiting = undefined;
      if (w) w.resolve(line);
      else this.#lines.push(line);
    });
    this.#rl.on('SIGINT', () => process.exit(130));
    this.#rl.on('close', () => {
      this.#closed = true;
      this.#waiting?.reject(new Error(tr`The input ended before the operation was complete.`));
    });
  }

  /** The input has ended (the pipe is finished or Ctrl-D was pressed), so nothing more can be asked. */
  get closed(): boolean {
    return this.#closed && !this.#lines.length;
  }

  #line(question: string): Promise<string> {
    // readline redraws this line with the prompt it remembers; unless it is told, backspace would erase the question.
    this.#rl.setPrompt(question);
    if (this.#rl.terminal) this.#rl.prompt();
    else process.stdout.write(question);
    const ready = this.#lines.shift();
    if (ready !== undefined) return Promise.resolve(ready);
    if (this.#closed) return Promise.reject(new Error(tr`The input ended before the operation was complete.`));
    return new Promise((resolve, reject) => {
      this.#waiting = { resolve, reject };
    });
  }

  /** Pressing Enter uses the default. */
  async ask(question: string, fallback = ''): Promise<string> {
    const line = await this.#line(tr`${question}${fallback ? tr` (default ${fallback})` : ''}: `);
    return line.trim() || fallback;
  }

  /**
   * Asks for a credential without showing what is typed. A private key has several lines: if the first one is
   * -----BEGIN, it reads until the line with -----END.
   */
  async secret(question: string): Promise<string> {
    process.stdout.write(tr`${question} (what you type is not shown): `);
    this.#muted = true;
    try {
      const lines = [(await this.#line('')).trim()];
      while (lines[0]?.startsWith('-----BEGIN') && !lines.at(-1)?.startsWith('-----END')) {
        lines.push((await this.#line('')).trim());
      }
      return lines.join('\n');
    } finally {
      this.#muted = false;
      process.stdout.write('\n');
    }
  }

  async confirm(question: string, fallback = false): Promise<boolean> {
    const line = (await this.#line(tr`${question} (${fallback ? 'Y/n' : 'y/N'})`)).trim();
    return line ? /^y(es)?$/i.test(line) : fallback;
  }

  close() {
    this.#waiting = undefined;
    this.#rl.close();
  }
}
