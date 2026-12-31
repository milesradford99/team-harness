// The driver for Google Antigravity (D-92): uses the official program agy installed on the machine, in ACP mode. Direct
// mode only: the official login may not be used outside its own program.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlanWindow, TurnEvent } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Acp } from './acp.ts';
import type { Agent, Ended, TurnJob } from './agent.ts';
import { antigravityArgs, hello, needModels, openSession } from './antigravity-cli.ts';
import { Listener } from './antigravity-listen.ts';
import { useModel } from './antigravity-models.ts';
import { covers, isExhausted, spentIn, UsageAsker } from './antigravity-plan.ts';
import { readAntigravityLine } from './antigravity-record.ts';
import { searchTools, serveTools } from './antigravity-tools.ts';
import { antigravityWindow } from './context-window.ts';
import { directEnv } from './direct-env.ts';
import { missingGuide } from './missing-guide.ts';
import { endedBy } from './plan.ts';
import { needProgram } from './programs.ts';
import { AUTH_SAID, plainError } from './progress.ts';
import { rehearsedAntigravity } from './rehearsal.ts';
import { writeFile } from './safe-fs.ts';
import { recordSpent } from './sdk-usage.ts';
import { machineEnv, ownAntigravityEnv } from './turn-env.ts';

/** A custom agent for read-only sessions, written into the session's own directory. */
const READER = 'team-harness-reader';

const GUARD = fileURLToPath(new URL('./antigravity-guard.ts', import.meta.url));

/**
 * Timers inside a session are blocked, like those turned off in Claude Code (D-39): the turn would not end until they
 * fire, and with a daily one it would never end.
 */
const NO_SCHEDULE =
  '(Team Harness) Timers cannot be set here. To look again later, use the wait tool of team. If that tool is missing, or it has to run regularly, tell the requester that this is not possible.';

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const deny = (reason: string) => `echo ${quote(JSON.stringify({ decision: 'deny', reason }))}`;

/**
 * A hook that runs before every tool call, https://antigravity.google/docs/hooks. Calls by subagents go through it too
 * (tested). If the command itself fails, agy lets the call through, so a front script that did not run also has to
 * print a block.
 */
function hooksOf({ req }: TurnJob) {
  const [matcher, command] = req.readTools
    ? [
        '*',
        `${quote(process.execPath)} ${quote(GUARD)} || ${deny('(Team Harness) This call could not be checked, so it was blocked.')}`,
      ]
    : ['schedule', deny(NO_SCHEDULE)];
  return { 'team-harness': { PreToolUse: [{ matcher, hooks: [{ type: 'command', command, timeout: 60 }] }] } };
}

/**
 * Team skills are in .claude/skills and it only knows .agents, so point it there. A read-only session also gets an
 * agent that can only read files (D-69).
 */
function equip(job: TurnJob, guide: string): string[] {
  const { paths: p, req } = job;
  const entries = [{ path: join(p.ws, '.claude/skills') }];
  writeFile(p.ws, '.agents/skills.json', JSON.stringify({ entries }));
  writeFile(p.ws, '.agents/hooks.json', JSON.stringify(hooksOf(job)));
  if (!req.readTools) return [];
  const about = ['---', `name: ${READER}`, 'description: Read-only assistant', 'tools: [read_file]', '---'];
  writeFile(p.ws, `.agents/agents/${READER}.md`, `${about.join('\n')}\n\n${guide}\n`);
  return ['--agent', READER];
}

/** Error messages contain the status code, like `RESOURCE_EXHAUSTED (code 429): …`. */
function failureOf(error: string, plan: PlanWindow[], model: string) {
  if (isExhausted(error)) return { error, ...endedBy(spentIn(plan, model)) };
  const status = Number(/\(code (\d{3})\)/.exec(error)?.[1]) || undefined;
  const denied = status === 401 || status === 403 || /重新登录|sign in again/.test(error);
  return { error, said: denied ? AUTH_SAID.either : plainError(status, error) };
}

/** Collects events and hands them on in batches as the process delivers them. */
class Outlet {
  #queue: TurnEvent[] = [];
  #more = Promise.withResolvers<void>();
  #done = false;
  push = (e: TurnEvent[]) => {
    this.#queue.push(...e);
    this.#more.resolve();
  };
  end = () => {
    this.#done = true;
    this.#more.resolve();
  };
  async *events(): AsyncGenerator<TurnEvent> {
    for (;;) {
      yield* this.#queue.splice(0);
      if (this.#done) return;
      await this.#more.promise;
      this.#more = Promise.withResolvers();
    }
  }
}

/** Only returns when everything in this turn has been answered: the command and each message added along the way. */
async function converse({ req, additions }: TurnJob, acp: Acp, heard: Listener, sessionId: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let open = 0;
  const prompt = (text: string) => {
    open++;
    acp.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }).then(() => {
      heard.answered();
      // An added message ends the previous answer at once while the work goes on, so the last message is the one to
      // wait for.
      if (--open) return;
      additions.close();
      resolve();
    }, reject);
  };
  prompt(req.prompt);
  // It reads this as soon as the current step is done.
  additions.open((a) => {
    heard.give(a.id);
    prompt(a.text);
  });
  await promise;
}

async function* run(job: TurnJob): AsyncGenerator<TurnEvent, Ended> {
  const { run: where, req, paths: p, cwd, resume } = job;
  if (!('direct' in where)) throw new Error(tr`Antigravity only works in direct mode.`);
  const { direct } = where;
  const guide = missingGuide(job);
  const rehearsed = direct.rehearse ? rehearsedAntigravity(direct.rehearse, p) : undefined;
  const home = rehearsed?.home ?? direct.home;
  const args = [...antigravityArgs(home), '--dangerously-skip-permissions', ...equip(job, guide)];
  const tools = await serveTools([...(req.tools ?? []), ...(req.readTools ? searchTools(cwd) : [])]);
  const base = home ? ownAntigravityEnv() : machineEnv();
  const env = { ...directEnv(direct, req, p, base), ...antigravityWindow(direct.context), ...rehearsed?.env };
  const child = job.launch({ command: needProgram('antigravity'), args, env });
  const out = new Outlet();
  const heard = new Listener(job, out.push);
  let sessionId = resume;
  let failed: string | undefined;
  const asker = new UsageAsker();
  let plan: PlanWindow[] = [];
  const acp: Acp = new Acp(child, {
    update: (u) => void (asker.take(u) || heard.update(u)),
    ask(method) {
      if (method !== 'elicitation/create') throw new Error(tr`${method} is not supported`);
      if (heard.form()) {
        // Stop and wait for the answer; anything unread is left for the next turn.
        job.additions.close();
        setImmediate(() => acp.notify('session/cancel', { sessionId }));
      }
      return { action: 'cancel' };
    },
  });
  const work = async () => {
    await hello(acp);
    const place = { cwd, mcpServers: tools.servers, ...(cwd === p.ws ? {} : { additionalDirectories: [p.ws] }) };
    const more = req.readTools ? {} : { _meta: { antigravity: { systemPrompt: { append: guide } } } };
    const s = await openSession(acp, { ...place, ...more }, resume);
    sessionId = s.sessionId;
    out.push([{ type: 'session', sessionId }]);
    needModels(s);
    // When only looking at prompts, the login is fake and the chosen model cannot be listed.
    heard.model = await useModel(acp, s, rehearsed ? {} : direct);
    await converse(job, acp, heard, sessionId);
    // Ask about the quota once the work is done: when it is used up, only this tells when it comes back. Not after a
    // question or a stop, because the process is finishing.
    if (heard.asked || req.signal?.aborted) return;
    plan = await asker.ask(acp, sessionId);
    const [windows, others] = [true, false].map((mine) => plan.filter((w) => covers(w, heard.model) === mine));
    if (plan.length) out.push([{ type: 'plan', windows: windows ?? [], others: others ?? [] }]);
  };
  const working = work()
    .catch((e: Error) => {
      failed = e.message;
    })
    .finally(() => {
      job.additions.close();
      acp.end();
    });
  void acp.closed.then(() => working).then(out.end);
  try {
    yield* out.events();
  } finally {
    tools.close();
  }
  recordSpent(p.sdkUsage, req.turnId, heard.spent);
  if (req.signal?.aborted) return { type: 'ended', sessionId, outcome: 'stopped' };
  if (heard.asked) {
    yield { type: 'asked', questions: heard.asked };
    return { type: 'ended', sessionId, outcome: 'ok' };
  }
  const error =
    failed ?? heard.trouble ?? (heard.last.text.trim() ? undefined : tr`Antigravity exited without an answer`);
  if (error) return { type: 'ended', sessionId, outcome: 'error', ...failureOf(error, plan, heard.model) };
  yield { type: 'reply', text: heard.last.text, notesRead: [...heard.notesRead] };
  return { type: 'ended', sessionId, outcome: 'ok' };
}

export const antigravity: Agent = {
  name: 'antigravity',
  run,
  transcripts: {
    dir: 'antigravity-cli/brain',
    inside: '.system_generated/logs/transcript_full.jsonl',
    isFile: (file, id) => file.startsWith(`${id}/`),
    read: readAntigravityLine,
  },
  ownConfig: () => join(homedir(), '.gemini'),
  resumeCommand: (id) => `agy --conversation ${id}`,
  effortFlag: '--effort',
  withWindow: (command, { context }) =>
    [...Object.entries(antigravityWindow(context)).map((e) => e.join('=')), command].join(' '),
};
