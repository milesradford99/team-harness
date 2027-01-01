// Claude Code: driven by the official Agent SDK, which hands the process it starts to the runner. In the sandbox, the
// version that comes with the SDK is used and only loads the configuration written by the service. Direct mode uses the
// claude installed on the machine, just like starting it in a terminal, or a separate login: the program that comes
// with the SDK with a configuration directory of its own (D-78).
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type CanUseTool, type HookCallbackMatcher, type Options, query } from '@anthropic-ai/claude-agent-sdk';
import type { Question, TurnEvent } from '../contracts/index.ts';
import type { Agent, Ended, OnComputer, TurnJob } from './agent.ts';
import { accountToolsOf, FEWER_SKILLS, NO_REPORTING, OFF, READ_BOTH, withoutSearch } from './claude-defaults.ts';
import { type Failure, failureOf, thrown, unlessLockedOut } from './claude-failures.ts';
import { ClaudeInput, ECHO } from './claude-input.ts';
import { readMessage, sentIn } from './claude-messages.ts';
import { ClaudePlan } from './claude-plan.ts';
import { readClaudeLine } from './claude-record.ts';
import { noteContext } from './context-size.ts';
import { ownClaudeWindow } from './context-window.ts';
import { reportDenials } from './denials.ts';
import { directEnv, directProxy } from './direct-env.ts';
import { withSupplement } from './missing-guide.ts';
import { UNSEEN, withoutImages } from './no-images.ts';
import { trackNoteReads } from './note-reads.ts';
import { computerEnv } from './on-computer.ts';
import { bundledClaude, needProgram } from './programs.ts';
import { AUTH_SAID, Progress, QUESTION_SENT } from './progress.ts';
import { rehearsedClaude } from './rehearsal.ts';
import { recordSdkUsage } from './sdk-usage.ts';
import { CLAUDE_NO_TELEMETRY, claudeEnv, machineEnv, ownClaudeEnv, ownClaudeSettings } from './turn-env.ts';
import { claudeTools } from './turn-tools.ts';

/**
 * Read-only sessions only get these built-in tools and nothing else (D-69). In direct mode, MCP servers configured on
 * the machine are left out too.
 */
const toolOptions = ({ tools, readTools }: TurnJob['req']): Options => ({
  mcpServers: claudeTools(tools),
  ...(readTools ? { tools: ['Read', 'Grep', 'Glob'], strictMcpConfig: true } : {}),
});

/** Thinking effort. Claude Code replaces a level the model does not support with one it does (D-104). */
const effortOf = (effort: string | undefined): Options =>
  effort ? { effort: effort as Options['effort'] & string } : {};

const BOX_SETTINGS = { ...READ_BOTH, ...FEWER_SKILLS, ...NO_REPORTING, skipWebFetchPreflight: true };

/**
 * Runs on a member's computer (D-85): the connector finds the main program. Only the MCP servers given here are used,
 * not others configured on that computer, and there are no notes.
 */
const computerOptions = ({ place, model, effort, context }: OnComputer, req: TurnJob['req']): Options => ({
  model,
  ...effortOf(effort),
  pathToClaudeCodeExecutable: 'claude',
  settingSources: ['project'],
  // Recording would save the member's screen to a file, and it is not needed.
  disallowedTools: [...withoutSearch(req), 'mcp__computer__recording'],
  env: computerEnv(model, context),
  strictMcpConfig: true,
  mcpServers: { ...claudeTools(req.tools), ...(place.driver ? { computer: place.driver } : {}) },
  settings: { env: CLAUDE_NO_TELEMETRY, ...BOX_SETTINGS, autoMemoryEnabled: false },
});

/** The options that differ between the ways of running. */
function placeOptions({ run, req, paths: p, cwd }: TurnJob): Options {
  // Notes are Claude Code's own auto memory, with its directory pointed at the session's notes.
  const memory = { autoMemoryEnabled: true, autoMemoryDirectory: p.notes };
  if ('direct' in run) {
    // When working in a directory someone else chose, the machine's own settings decide which rules are read.
    const { home } = run.direct;
    // env in the settings overrides the environment of the process, so the proxy and the separate login have to be
    // given again through the settings (D-77, D-78).
    const env = {
      ...(home ? ownClaudeSettings(home) : {}),
      ...directProxy(run.direct, req.turnId),
      ...ownClaudeWindow(run.direct, home ?? claudeCode.ownConfig(), cwd),
      ...CLAUDE_NO_TELEMETRY,
      ...rehearsedClaude(run.direct.rehearse),
    };
    const settings = {
      ...{ env, ...FEWER_SKILLS, ...NO_REPORTING, ...accountToolsOf(run.direct) },
      ...(cwd === p.ws ? READ_BOTH : {}),
      ...(req.workspace ? memory : {}),
    };
    return {
      ...(run.direct.model ? { model: run.direct.model } : {}),
      ...effortOf(run.direct.effort),
      pathToClaudeCodeExecutable: home ? bundledClaude() : needProgram('claude-code'),
      settingSources: ['user', 'project', 'local'],
      disallowedTools: OFF,
      env: {
        ...directEnv(run.direct, req, p, home ? ownClaudeEnv(home) : machineEnv()),
        ...CLAUDE_NO_TELEMETRY,
        ...rehearsedClaude(run.direct.rehearse),
      },
      ...(run.direct.rehearse ? { persistSession: false } : {}),
      // When the working directory belongs to someone else, team skills are loaded from the session's own directory and
      // nothing is written there.
      ...(cwd === p.ws ? {} : { additionalDirectories: [p.ws] }),
      settings,
    };
  }
  if ('computer' in run) return computerOptions(run.computer, req);
  return {
    model: run.sandbox.model,
    ...effortOf(run.sandbox.effort),
    settingSources: ['project'],
    disallowedTools: withoutSearch(req),
    env: claudeEnv(run.sandbox, p, req.commander),
    // Without a Harness repository, notes are turned off, since nobody would collect them (D-58). Domains are not
    // looked up at claude.ai before opening a page: many machines cannot reach it, and the gateway decides what can be
    // accessed anyway (INV-02).
    settings: { ...BOX_SETTINGS, ...memory, autoMemoryEnabled: !!req.workspace },
  };
}

/**
 * After each batch of tool calls, adds the gateway's reasons for refusals to the model's context: clients like git only
 * show HTTP 403.
 */
function hooks({ run, req, denials }: TurnJob, notesRead: Set<string>, onHidden: () => void): Options['hooks'] {
  const noteFiles = (req.workspace?.notes ?? []).map((f) => f.path);
  const report = (event: Parameters<typeof reportDenials>[1]): HookCallbackMatcher[] => [
    {
      hooks: [
        async (input) => {
          trackNoteReads(input, noteFiles, notesRead);
          return reportDenials(denials, event);
        },
      ],
    },
  ];
  // Direct mode uses the machine's own model settings, so whether images work is unknown here; stay out of it.
  const blind = !('direct' in run) && !('sandbox' in run ? run.sandbox : run.computer).images;
  const hidePictures: HookCallbackMatcher = {
    hooks: [
      async (input) => {
        const updatedToolOutput = input.hook_event_name === 'PostToolUse' ? withoutImages(input) : undefined;
        if (!updatedToolOutput) return {};
        onHidden();
        return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput } };
      },
    ],
  };
  return {
    PostToolUse: [...report('PostToolUse'), ...(blind ? [hidePictures] : [])],
    PostToolUseFailure: report('PostToolUseFailure'),
    PostToolBatch: report('PostToolBatch'),
  };
}

/**
 * The agent asks something back: the service puts the question into the group and the turn ends here. Once answered,
 * resume carries on (D-63). Under bypass no other tool comes asking; only with this callback does Claude Code give the
 * model AskUserQuestion.
 */
const askInChat =
  (progress: Progress, asked: (q: Question[]) => void): CanUseTool =>
  async (tool, input) => {
    if (tool !== 'AskUserQuestion') return { behavior: 'allow', updatedInput: input };
    const questions = input.questions as Question[];
    const message = progress.hold(questions);
    if (message) return { behavior: 'deny', message };
    asked(questions);
    return {
      behavior: 'deny',
      message: QUESTION_SENT,
      interrupt: true,
    };
  };

/**
 * The session's own paths (working directory, notes directory) are not written into the system prompt; Claude Code puts
 * them into the first message. Then several tasks have exactly the same system prompt, and later ones can use the cache
 * written by earlier ones (D-121). The front does not write code and has a system prompt entirely of its own in place
 * of the built-in one; rule files, the memory index and environment information are still added to the conversation by
 * Claude Code (D-84).
 */
const systemPromptOf = ({ req, append: most }: TurnJob): Options['systemPrompt'] => {
  const append = withSupplement(most, req);
  return req.readTools ? append : { type: 'preset', preset: 'claude_code', append, excludeDynamicSections: true };
};

const refusedSaid = ({ run }: TurnJob) => ('direct' in run ? AUTH_SAID.either : AUTH_SAID.key);

async function* run(job: TurnJob): AsyncGenerator<TurnEvent, Ended> {
  const { req, paths: p, resume } = job;
  let sessionId = resume;
  let failed: Failure | undefined;
  let questions: Question[] | undefined;
  const progress = new Progress();
  const plan = new ClaudePlan();
  const notesRead = new Set<string>();
  const pictures = { hidden: false, told: false };
  const input = new ClaudeInput(req.prompt, job.additions);
  const abort = new AbortController();
  const stop = () => abort.abort();
  req.signal?.addEventListener('abort', stop);
  if (req.signal?.aborted) stop();
  try {
    const options: Options = {
      ...toolOptions(req),
      ...placeOptions(job),
      cwd: job.cwd,
      systemPrompt: systemPromptOf(job),
      includePartialMessages: true,
      abortController: abort,
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      canUseTool: askInChat(progress, (q) => {
        questions = q;
        // Stop and wait for the answer; anything unread is left for the next turn.
        input.end();
      }),
      hooks: hooks(job, notesRead, () => {
        pictures.hidden = true;
      }),
      // Passed to Claude Code on stdin, not on the command line (the SDK's future default).
      settingsDelivery: 'initialize',
      // With TH_DEBUG=1, Claude Code's debug log goes into the session's tmp directory.
      ...(process.env.TH_DEBUG ? { debugFile: join(p.tmp, 'claude-debug.log') } : {}),
      extraArgs: ECHO,
      spawnClaudeCodeProcess: job.launch,
      ...(resume ? { resume } : {}),
    };
    for await (const m of unlessLockedOut(refusedSaid(job), query({ prompt: input.messages(), options }))) {
      yield* input.watch(m);
      yield* readMessage(progress, m);
      noteContext(p, sentIn(m));
      yield* plan.read(m);
      if (pictures.hidden && !pictures.told) {
        pictures.told = true;
        yield { type: 'notice', text: UNSEEN };
      }
      if (m.type === 'system' && m.subtype === 'init') {
        sessionId = m.session_id;
        yield { type: 'session', sessionId };
      }
      if (m.type !== 'result') continue;
      sessionId = m.session_id;
      recordSdkUsage(p.sdkUsage, req.turnId, m, resume !== undefined);
      failed = failureOf(m, plan);
      if (!failed && m.subtype === 'success' && m.result.trim()) {
        yield { type: 'reply', text: m.result, notesRead: [...notesRead] };
      }
    }
  } catch (e) {
    // When the model service fails, the SDK first gives a result and then throws; what was recognized earlier is more
    // accurate.
    failed ??= thrown(e as Error);
    abort.abort();
  } finally {
    req.signal?.removeEventListener('abort', stop);
  }
  if (req.signal?.aborted) return { type: 'ended', sessionId, outcome: 'stopped' };
  if (questions) {
    // Stopping at a question is our own interruption; the SDK takes it for an abnormal end.
    yield* progress.asked(questions, notesRead);
    return { type: 'ended', sessionId, outcome: 'ok' };
  }
  if (failed) return { type: 'ended', sessionId, outcome: 'error', ...failed };
  yield* progress.kept();
  return { type: 'ended', sessionId, outcome: 'ok' };
}

export const claudeCode: Agent = {
  name: 'claude-code',
  run,
  transcripts: {
    dir: 'projects',
    isFile: (file, id) => file.endsWith(`/${id}.jsonl`),
    read: readClaudeLine,
    folder: (file) => file.replace(/\.jsonl$/, ''),
    child: (file, id) => `${file.replace(/\.jsonl$/, '')}/subagents/agent-${id}.jsonl`,
  },
  ownConfig: () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
  resumeCommand: (id, program = 'claude') => `${program} --resume ${id}`,
  effortFlag: '--effort',
  withWindow(command, own, cwd) {
    const [set] = Object.entries(ownClaudeWindow(own, own.home ?? this.ownConfig(), cwd));
    if (!set) return command;
    // A separate login is started by team-harness claude, which leaves out variables starting with CLAUDE_; the version
    // installed on the machine may not have this option yet.
    return own.home ? `${command} --autocompact ${set[1]}` : `${set.join('=')} ${command}`;
  },
};
