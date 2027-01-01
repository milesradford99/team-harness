// Pi (https://github.com/earendil-works/pi): uses the pi installed on the machine in RPC mode, one JSON object per
// line. In the sandbox it gets a model configuration that only has the service's model relay; in direct mode it uses
// its own login, models and settings.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Question, TurnEvent, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { Agent, Ended, TurnJob } from './agent.ts';
import { noteContext } from './context-size.ts';
import { piWindow } from './context-window.ts';
import { takeDenials } from './denials.ts';
import { directEnv } from './direct-env.ts';
import { missingGuide } from './missing-guide.ts';
import { UNSEEN } from './no-images.ts';
import { noteReads } from './note-reads.ts';
import { ASK, ASK_TOOL, questionsOf } from './pi-ask.ts';
import { readPiLine } from './pi-record.ts';
import { needProgram } from './programs.ts';
import { Progress, plainError } from './progress.ts';
import { REHEARSED_PROVIDER } from './rehearsal.ts';
import { writeFile } from './safe-fs.ts';
import { type ModelSpend, recordSpent } from './sdk-usage.ts';
import { machineEnv, PLACEHOLDER, sandboxEnv } from './turn-env.ts';
import { callTool, claudeName, piTools } from './turn-tools.ts';

const EXTENSION = fileURLToPath(new URL('./pi-extension.ts', import.meta.url));
const PROVIDER = 'team-harness';
/** When the extension calls a tool for the agent, the title starts with this, followed by the name and parameters. */
const TOOL = 'team-harness:tool:';
/** If the tool failed, the answer starts with this (same as in pi-extension.ts). */
const FAILED = 'team-harness:failed:';
const PICTURES = 'team-harness:pictures:';

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost?: { total?: number };
}
interface Message {
  role: string;
  content: { type: string; text?: string }[] | string;
  stopReason?: string;
  errorMessage?: string;
  usage?: Usage;
  provider?: string;
  model?: string;
}
/** The messages of RPC mode used here (json.md and rpc-extension-ui.md in the Pi docs). */
type PiEvent =
  | { type: 'message_start' | 'message_end'; message: Message }
  | { type: 'message_update'; assistantMessageEvent: { type: string; delta?: string } }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: 'tool_execution_end'; result?: { details?: { imageUnsupportedByModel?: string } } }
  | { type: 'extension_ui_request'; id: string; method: string; title?: string }
  | { type: 'response'; command: string; success: boolean; error?: string }
  | { type: 'agent_settled' };

/** Progress and credits go by Claude Code's tool names; with the names mapped, they can be shared. */
const TOOLS: Record<string, string> = {
  bash: 'Bash',
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  grep: 'Grep',
  find: 'Glob',
  ls: 'Glob',
  [ASK]: 'AskUserQuestion',
};
/** Read-only sessions only get these built-in tools (D-69). */
const READ = ['read', 'grep', 'find', 'ls'];

/**
 * Pi does not know whether a model we wrote ourselves can think; it has to be stated before the thinking effort counts
 * (D-104). Claude uses the new form (adaptive plus output_config.effort); other Anthropic-compatible APIs get a number
 * of tokens for thinking, the same as in checks (gateway/ping.ts).
 */
const thinking = (model: string, effort: string | undefined) =>
  effort
    ? {
        reasoning: true,
        thinkingLevelMap: { xhigh: 'xhigh', max: 'max' },
        compat: { forceAdaptiveThinking: model.startsWith('claude-') },
      }
    : {};

function start(job: TurnJob, sessionId: string) {
  const { run, paths: p, req } = job;
  const args = ['--mode', 'rpc', '--session-id', sessionId, '--extension', EXTENSION];
  // The front does not write code, and its system prompt is entirely its own (D-84).
  args.push(
    '--skill',
    join(p.ws, '.claude/skills'),
    req.readTools ? '--system-prompt' : '--append-system-prompt',
    missingGuide(job),
  );
  // Tools not on the list do not exist, including those registered by other extensions on this machine.
  if (req.readTools) args.push('--tools', [...READ, ...(req.tools ?? []).map((t) => t.name)].join(','));
  const command = needProgram('pi');
  const tools = piTools(req.tools, req.readTools ? [] : [ASK_TOOL]);
  if ('direct' in run) {
    const { model, effort, context, rehearse } = run.direct;
    if (rehearse) args.push('--model', `${REHEARSED_PROVIDER}/model`, '--no-session');
    else if (model) args.push('--model', model);
    if (effort && !rehearse) args.push('--thinking', effort);
    const at = rehearse ? { TEAM_HARNESS_REHEARSE: JSON.stringify([REHEARSED_PROVIDER, rehearse]) } : {};
    const env = { ...directEnv(run.direct, req, p, machineEnv()), ...tools, ...piWindow(context), ...at };
    return job.launch({ command, args, env });
  }
  if ('computer' in run) throw new Error(tr`Pi cannot run on a member's computer.`);
  const { modelUrl, model, images, effort, context } = run.sandbox;
  // If the model only reads text, images stay in Pi's own transcript and the model gets a note (D-74). Without a
  // setting for the context window it is left out, and Pi assumes 128,000 (D-106).
  const window = context ? { contextWindow: context } : {};
  const models = [{ id: model, input: images ? ['text', 'image'] : ['text'], ...thinking(model, effort), ...window }];
  const provider = { baseUrl: modelUrl, api: 'anthropic-messages', apiKey: PLACEHOLDER, models };
  writeFile(p.config, 'models.json', JSON.stringify({ providers: { [PROVIDER]: provider } }));
  // .pi in the working directory was written by the agent, so it is not loaded as configuration.
  args.push('--model', `${PROVIDER}/${model}`, '--no-approve', ...(effort ? ['--thinking', effort] : []));
  const env = {
    ...sandboxEnv(p, req.commander),
    ...tools,
    PI_CODING_AGENT_DIR: p.config,
    PI_OFFLINE: '1',
    TEAM_HARNESS_MODEL_URL: modelUrl,
  };
  return job.launch({ command, args, env });
}

/** Split on newlines only: Node's readline also breaks at U+2028, which may appear inside JSON strings. */
async function* records(stdout: Readable): AsyncGenerator<PiEvent> {
  let rest = '';
  for await (const chunk of stdout.setEncoding('utf8')) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const l of lines) if (l.trim()) yield JSON.parse(l) as PiEvent;
  }
}

const textOf = (m: Message) =>
  typeof m.content === 'string' ? m.content : m.content.map((b) => (b.type === 'text' ? b.text : '')).join('');

/** What Pi says during a turn: progress, the final answer and usage. */
class Listener {
  readonly progress = new Progress();
  readonly #notes: string[];
  readonly #denials: string[];
  readonly #tools: TurnTool[];
  readonly #paths: TurnJob['paths'];
  readonly #answer: (id: string, value: string) => void;
  readonly notesRead = new Set<string>();
  #unseen = false;
  /** Every model request. */
  readonly spent: ModelSpend[] = [];
  /** The final answer. If something failed on the way and its own retry worked, the later one counts. */
  last: Message | undefined;
  refused: string | undefined;
  /** The agent asked a question, so the turn ends here. */
  asked: Question[] | undefined;

  constructor({ req, denials, paths }: TurnJob, answer: (id: string, value: string) => void) {
    this.#notes = (req.workspace?.notes ?? []).map((f) => f.path);
    this.#denials = denials;
    this.#paths = paths;
    this.#tools = req.tools ?? [];
    this.#answer = answer;
  }

  read(e: PiEvent): TurnEvent[] {
    switch (e.type) {
      case 'message_start':
        return e.message.role === 'assistant' ? this.progress.message() : [];
      case 'message_update':
        return this.#update(e.assistantMessageEvent);
      case 'message_end':
        if (e.message.role === 'assistant') this.#count(e.message);
        return [];
      case 'tool_execution_start': {
        const given = this.#tools.some((t) => t.name === e.toolName);
        const name = given ? claudeName(e.toolName) : (TOOLS[e.toolName] ?? e.toolName);
        noteReads(name, e.args, this.#notes, this.notesRead);
        return this.progress.calls([{ id: e.toolCallId, name, input: e.args }]);
      }
      case 'tool_execution_end':
        if (this.#unseen || !e.result?.details?.imageUnsupportedByModel) return [];
        this.#unseen = true;
        return [{ type: 'notice', text: UNSEEN }];
      case 'extension_ui_request':
        // Only answers what needs an answer: our own extension asking whether requests were refused. Nobody can click
        // other extensions' dialogs, so they all count as canceled.
        if (['select', 'confirm', 'input', 'editor'].includes(e.method)) this.#ask(e.id, e.title ?? '');
        return [];
      case 'response':
        // Failing to pass on an added message does not make the turn fail; what was not read gets a turn of its own.
        if (!e.success && e.command !== 'steer') this.refused = e.error ?? tr`${e.command} failed`;
        return [];
      default:
        return [];
    }
  }

  #ask(id: string, title: string) {
    if (title.startsWith(TOOL)) {
      const { name, input } = JSON.parse(title.slice(TOOL.length));
      if (name === ASK) return this.#answer(id, this.#question(input));
      void callTool(this.#tools, name, input).then((r) =>
        this.#answer(id, r.images?.length ? `${PICTURES}${JSON.stringify(r)}` : `${r.failed ? FAILED : ''}${r.text}`),
      );
    } else this.#answer(id, title === 'team-harness:denials' ? (takeDenials(this.#denials) ?? '') : '');
  }

  #question(input: Record<string, unknown>): string {
    const questions = questionsOf(input);
    if (!questions.length) return 'There is no question to show. Check the format of questions.';
    this.asked = questions;
    return '(Team Harness) The question was sent to the group. Stop here for now; you will continue once it is answered.';
  }

  #update(u: { type: string; delta?: string }): TurnEvent[] {
    if (u.type === 'text_start') this.progress.block();
    return u.type === 'text_delta' ? this.progress.text(u.delta ?? '') : [];
  }

  #count(m: Message) {
    this.last = m;
    const { usage: u } = m;
    if (!u) return;
    const sent = { input: u.input, cacheRead: u.cacheRead, cacheCreation: u.cacheWrite };
    noteContext(this.#paths, sent);
    this.spent.push({
      model: [m.provider, m.model].filter(Boolean).join('/'),
      ...sent,
      output: u.output,
      ...{ searches: 0, costUsd: u.cost?.total ?? 0 },
    });
  }

  failure(): { error: string; said: string } | undefined {
    const { last, refused } = this;
    const ok = last && last.stopReason !== 'error' && last.stopReason !== 'aborted';
    if (ok && !refused) return undefined;
    const error = refused ?? last?.errorMessage ?? tr`Pi exited without an answer`;
    return { error, said: plainError(Number(/^\d{3}\b/.exec(error)?.[0]) || undefined, error) };
  }
}

async function* run(job: TurnJob): AsyncGenerator<TurnEvent, Ended> {
  const { req, paths: p } = job;
  const sessionId = job.resume ?? crypto.randomUUID();
  const child = start(job, sessionId);
  const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
  // If Pi is gone first when stopping, writing gives EPIPE; what happened can be seen on stdout.
  child.stdin.on('error', () => {});
  const heard = new Listener(job, (id, value) =>
    send({ type: 'extension_ui_response', id, ...(value ? { value } : { cancelled: true }) }),
  );
  yield { type: 'session', sessionId };
  send({ type: 'prompt', message: req.prompt });
  // It reads this as soon as the current step is done (steer in rpc-commands.md of the Pi docs).
  job.additions.open((a) => send({ type: 'steer', message: a.text }));
  let interrupted = false;
  for await (const e of records(child.stdout)) {
    yield* heard.read(e);
    if (heard.asked && !interrupted) {
      // Stop and wait for the answer; anything unread is left for the next turn.
      interrupted = true;
      job.additions.close();
      send({ type: 'abort' });
    }
    // Pi sends this message when it has read one. There is no ID, so match by content.
    if (e.type === 'message_start' && e.message.role === 'user') {
      const text = textOf(e.message);
      yield* job.additions.read((a) => a.text === text);
    }
    // Close its stdin; it exits by itself after finishing.
    if (e.type === 'agent_settled' || heard.refused) {
      job.additions.close();
      child.stdin.end();
    }
  }
  recordSpent(p.sdkUsage, req.turnId, heard.spent);
  if (req.signal?.aborted) return { type: 'ended', sessionId, outcome: 'stopped' };
  if (heard.asked) {
    yield* heard.progress.asked(heard.asked, heard.notesRead);
    return { type: 'ended', sessionId, outcome: 'ok' };
  }
  const failed = heard.failure();
  if (failed) return { type: 'ended', sessionId, outcome: 'error', ...failed };
  const text = heard.last ? textOf(heard.last) : '';
  if (text.trim()) yield { type: 'reply', text, notesRead: [...heard.notesRead] };
  return { type: 'ended', sessionId, outcome: 'ok' };
}

export const pi: Agent = {
  name: 'pi',
  run,
  transcripts: { dir: 'sessions', isFile: (file, id) => file.endsWith(`_${id}.jsonl`), read: readPiLine },
  ownConfig: () => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi/agent'),
  resumeCommand: (id) => `pi --session ${id}`,
  effortFlag: '--thinking',
};
