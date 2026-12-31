// Controlling the screen: talks to Cua Driver (MCP, one JSON-RPC message per line on standard input and output). Used
// when the agent stays with the service (D-95);
// if the whole agent runs on this computer, it starts Cua Driver itself and this is not needed.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { tr } from '../../lang/index.ts';

interface Reply {
  id?: number;
  result?: { tools?: object[]; content?: object[]; isError?: boolean };
  error?: { message: string };
}

/**
 * Starting and listing its tools takes less than a second; if nothing came by this time it counts as missing, and the
 * task can still run commands.
 */
const START_MS = 15_000;

export class Screen {
  #say: ((m: object) => void) | undefined;
  #seq = 0;
  readonly #waiting = new Map<number, { done: (r: Reply) => void; failed: (e: Error) => void }>();

  /** Starts it and returns which tools it has. */
  async tools(driver: { command: string; args: string[] }) {
    const child = spawn(driver.command, driver.args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const gone = (e: Error) => {
      this.#say = undefined;
      for (const w of this.#waiting.values()) w.failed(e);
      this.#waiting.clear();
    };
    child.stdin.on('error', () => {});
    child.on('error', gone);
    child.on('exit', () => gone(new Error(tr`The screen control component has exited`)));
    createInterface({ input: child.stdout }).on('line', (l) => this.#heard(l));
    this.#say = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const slow = setTimeout(() => child.kill(), START_MS);
    try {
      const clientInfo = { name: 'team-harness', version: '1' };
      await this.#ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo });
      this.#say?.({ method: 'notifications/initialized' });
      return { tools: (await this.#ask('tools/list', {})).tools ?? [] };
    } finally {
      clearTimeout(slow);
    }
  }

  call = (name: string, input: unknown) => this.#ask('tools/call', { name, arguments: input });

  async #ask(method: string, params: object) {
    const id = ++this.#seq;
    const r = await new Promise<Reply>((done, failed) => {
      if (!this.#say) return failed(new Error(tr`The screen control component is not running`));
      this.#waiting.set(id, { done, failed });
      this.#say({ id, method, params });
    });
    if (r.error) throw new Error(r.error.message);
    return r.result ?? {};
  }

  #heard(line: string) {
    let r: Reply;
    try {
      r = JSON.parse(line) as Reply;
    } catch {
      return;
    }
    if (r.id === undefined) return;
    this.#waiting.get(r.id)?.done(r);
    this.#waiting.delete(r.id);
  }
}
