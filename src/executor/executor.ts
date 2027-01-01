// The executor itself: prepares the session directory, lets the chosen agent (agent.ts) run a turn, cleans up processes
// when stopped, then collects notes and seals the transcript. It knows no particular agent and does not care whether
// one runs in a sandbox.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ComputerPort, Executor, TurnEvent, TurnRequest } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Additions } from './additions.ts';
import { type Agent, type AgentName, boxOf, type Ended, type RunIn, using } from './agent.ts';
import { antigravity } from './antigravity.ts';
import { claudeCode } from './claude-code.ts';
import { withHands } from './computer-hands.ts';
import { lastContext } from './context-size.ts';
import { environmentSkill, SKILL_FILE } from './environment-skill.ts';
import { docsGuide, furnish, type HarnessDocs, refurnish } from './furnish.ts';
import { LOCAL_SKILL, LOCAL_SKILL_FILE } from './local-skill.ts';
import { UNSEEN } from './no-images.ts';
import { withComputers } from './on-computer.ts';
import { OUT_BESIDE, outboxGuide, sessionFiles } from './outbox.ts';
import { pi } from './pi.ts';
import { repoGuide, writeIndex } from './place-repos.ts';
import { killTurn } from './process-tree.ts';
import { TALK } from './progress.ts';
import { pastEntries } from './record-entries.ts';
import { markOurs, removeTree } from './recycle.ts';
import { placeRepoCommand } from './repo-command.ts';
import { resuming } from './resume.ts';
import { RUNNER, spawnRunner } from './runner-link.ts';
import { readNotes, writeFile } from './safe-fs.ts';
import { isOurProcess, prepare, type SessionPaths, sessionPaths } from './session-dir.ts';
import { SNAPSHOT_GUIDE } from './snapshot-view.ts';
import { pin, pinnedIn, type Snapshots, snapshotProblem } from './snapshots.ts';
import { TEAM_GUIDE } from './team-commands.ts';
import { placeCommands } from './th-command.ts';
import { TOOL_SKILL_FILE, toolSkill } from './tool-skill.ts';
import { checkTranscript, sealTranscript, transcriptsIn } from './transcript.ts';

export interface ExecutorOptions {
  /** The service's data directory; session directories are <dataDir>/s/<sessionKey>/. */
  dataDir: string;
  agent: AgentName;
  run: RunIn;
  /**
   * The team's shared snapshots (D-75). In direct mode the agent stays on the machine and only the commands in them are
   * brought over (D-86).
   */
  snapshots: Snapshots;
  /**
   * Computers paired by members (D-85). From the sandbox the whole agent moves there; in direct mode it stays here and
   * works on the computer remotely (D-95).
   */
  computers?: ComputerPort | undefined;
  /** Where projects without a remote are served this time; `team-harness://` is rewritten to it (D-87). */
  projectsUrl: string;
  /** Only with a Harness repository. */
  harness?: HarnessDocs & {
    url: string;
    /** The one used when the repository has no env/setup.sh. */
    defaultSetup: string;
  };
}

export const AGENTS: Record<AgentName, Agent> = { 'claude-code': claudeCode, pi, antigravity };

/** How to run this turn: with the model asked for by name, if there is one. */
const runOf = (run: RunIn, { model }: TurnRequest): RunIn =>
  'sandbox' in run ? { sandbox: boxOf(run.sandbox, model) } : { direct: model ? using(run.direct, model) : run.direct };

/**
 * After stopping, let the runner clean up the sandbox's proxy processes before it exits; if that takes longer than
 * this, kill it.
 */
const RUNNER_GRACE_MS = 2000;

const LOST = tr`The earlier conversation was not saved. This is a new session.`;

const signal = (pid: number, s: NodeJS.Signals): boolean => {
  try {
    return process.kill(pid, s);
  } catch {
    return false;
  }
};

/**
 * Kills the processes of a session, but only ones that are certainly its own: the system may have reused the pid, so
 * the command line has to contain the marker noted at the start or the runner's path.
 */
async function kill(p: SessionPaths, sandboxed: boolean): Promise<number> {
  let state: { runnerPid?: number; pgid?: number; marker?: string };
  try {
    state = JSON.parse(readFileSync(p.runnerState, 'utf8'));
  } catch {
    return 0;
  }
  const { pgid, runnerPid, marker = p.root } = state;
  const killed = pgid && isOurProcess(pgid, marker) ? 1 : 0;
  if (pgid && killed) killTurn(pgid, sandboxed);
  const alive = () => !!runnerPid && isOurProcess(runnerPid, RUNNER);
  if (!runnerPid || !alive()) return killed;
  // If the runner were killed outright, nobody would clean up the socat processes it set up for the sandbox.
  signal(runnerPid, 'SIGTERM');
  for (const until = Date.now() + RUNNER_GRACE_MS; alive() && Date.now() < until; ) await delay(20);
  if (alive()) signal(runnerPid, 'SIGKILL');
  return killed;
}

/**
 * Text appended to the agent's own system prompt. It has to be exactly the same for all tasks of a group and must not
 * contain the session's own paths (D-121). With read-only tools (the front) the built-in prompt is not used, and this
 * is all there is (D-84).
 */
function guideOf(
  req: TurnRequest,
  p: SessionPaths,
  cwd: string,
  o: { system: string | undefined; harness: string | undefined },
): string {
  // Team rules are in the session's own directory. An agent working in another directory would not read them, so tell
  // it directly.
  const rules = cwd === p.ws ? undefined : req.workspace?.agentsMd;
  const look = req.readTools;
  const out = cwd === p.ws ? OUT_BESIDE : p.outbox;
  const places = [
    repoGuide(req.repos ?? [], look, cwd === p.ws ? '' : `${p.ws}/`),
    docsGuide(p.ws, cwd, o.harness ?? '', req.repos),
    !look && o.system,
  ];
  // How the front talks is in its role description; leave out what it cannot do: sending files, writing memories,
  // changing the environment.
  const own = look ? [rules, req.guide] : [rules, TALK, outboxGuide(out), req.guide, req.workspace?.systemAppend];
  return [...own, ...places].filter(Boolean).join('\n\n');
}

/**
 * Puts in place what this session needs to see: once in the first turn; for read-only sessions, repositories are
 * updated every turn.
 */
async function fill(p: SessionPaths, req: TurnRequest, first: boolean, harness: ExecutorOptions['harness']) {
  if (first) await furnish(p, harness);
  if (req.readTools) await refurnish(p, req.repos);
  writeIndex(p.ws, req.repos ?? [], !req.readTools);
}

/**
 * Provided by the platform: the commands for server-side tools and for repositories, and a few built-in skills.
 * Read-only sessions do not need them.
 */
function equip(p: SessionPaths, req: TurnRequest, { run, harness }: ExecutorOptions) {
  if (req.readTools) return;
  // These describe how the sandbox differs from a normal machine, so direct mode does not need them.
  if ('sandbox' in run) writeFile(p.ws, LOCAL_SKILL_FILE, LOCAL_SKILL);
  placeCommands(p, req.commands);
  placeRepoCommand(p, req.repos);
  if (harness) writeFile(p.ws, TOOL_SKILL_FILE, toolSkill(harness.url));
  if (harness && !snapshotProblem()) writeFile(p.ws, SKILL_FILE, environmentSkill(harness));
}

export function createExecutor(o: ExecutorOptions): Executor {
  const { dataDir, run, computers: port } = o;
  const paths = (sessionKey: string) => sessionPaths(dataDir, sessionKey);
  const local = onThisMachine(o);
  if (!('sandbox' in run)) {
    const direct = { ...local, background: (sessionKey: string) => cwdOf(run, paths(sessionKey)) };
    return port ? withHands(direct, port) : direct;
  }
  if (!port) return local;
  return withComputers(local, { agent: AGENTS[o.agent], sandbox: run.sandbox, port, paths });
}

/** The directory the agent works in. */
const cwdOf = (run: RunIn, p: SessionPaths) => ('direct' in run && run.direct.dir) || p.ws;

/**
 * A new thread uses the newest snapshot and keeps it from then on. If that snapshot is gone (the data directory was
 * cleaned by hand), switch to the newest one and discard the thread's own layer.
 */
async function snapshotOf(
  { snapshots, run }: ExecutorOptions,
  p: SessionPaths,
  first: boolean,
): Promise<string | undefined> {
  const id = pinnedIn(p.root);
  const dir = id && snapshots.dir(id);
  // Direct mode only gains a few commands. Adding them later does not change the system the agent sees, so older
  // threads get them too.
  if (dir || (!first && !id && 'sandbox' in run)) return dir || undefined;
  if (id) for (const d of ['sys', 'sys.work']) await removeTree(join(p.root, d));
  const latest = snapshots.current;
  if (latest) pin(p.root, latest);
  return latest && snapshots.dir(latest);
}

function onThisMachine(o: ExecutorOptions): Executor {
  const agent = AGENTS[o.agent];
  const paths = (sessionKey: string) => sessionPaths(o.dataDir, sessionKey);
  // In direct mode the agent uses its usual configuration directory (or that of a separate login), and transcripts are
  // there too.
  const records = (p: SessionPaths) =>
    transcriptsIn('direct' in o.run ? (o.run.direct.home ?? agent.ownConfig()) : p.config, agent);
  const cleanup = (sessionKey: string) => kill(paths(sessionKey), 'sandbox' in o.run);

  /** Every running session; messages added along the way go here. */
  const running = new Map<string, Additions>();

  function attempt(
    req: TurnRequest,
    p: SessionPaths,
    resume: string | undefined,
    snapshot: string | undefined,
    additions: Additions,
  ): AsyncGenerator<TurnEvent, Ended> {
    const cwd = cwdOf(o.run, p);
    const denials: string[] = [];
    const run = runOf(o.run, req);
    const launch = spawnRunner({ ...o, run, req, paths: p, cwd, denials, ...(snapshot ? { snapshot } : {}) });
    // In the sandbox the shared environment is the whole system; in direct mode only some commands run in it.
    const system = snapshot && ('sandbox' in run ? SNAPSHOT_GUIDE : TEAM_GUIDE);
    const append = guideOf(req, p, cwd, { system, harness: o.harness?.url });
    return agent.run({ run, req, paths: p, cwd, resume, launch, append, denials, additions });
  }

  return {
    agent: agent.name,
    canReadOnly: 'sandbox' in o.run,
    reaches: 'direct' in o.run,
    blind: 'sandbox' in o.run && !o.run.sandbox.images ? UNSEEN : undefined,
    cleanup,
    transcript(sessionKey, sessionId) {
      const p = paths(sessionKey);
      return checkTranscript(records(p), p, sessionId);
    },

    lastContext: (sessionKey) => lastContext(paths(sessionKey)),

    past: (sessionKey, sessionId) => pastEntries(agent, records(paths(sessionKey)), sessionId),

    ...sessionFiles(paths),

    interject: (sessionKey, a) => running.get(sessionKey)?.push(a) ?? false,

    async discard(sessionKey) {
      await cleanup(sessionKey);
      await removeTree(paths(sessionKey).root);
    },

    async *runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
      if (req.readOnly && !this.canReadOnly) throw new Error(tr`Direct mode cannot guarantee read-only access.`);
      const p = paths(req.sessionKey);
      const { first } = prepare(p, req.workspace, req.memory);
      if (first) markOurs(p.root);
      const snapshot = await snapshotOf(o, p, first);
      await fill(p, req, first, o.harness);
      equip(p, req, o);
      // Stop was clicked while preparing, so do not start.
      if (req.signal?.aborted) return yield { type: 'ended', sessionId: req.resume, outcome: 'stopped' };
      // When stopped, kill the whole group at once without waiting for the agent to finish (INV-09).
      const stop = () => void cleanup(req.sessionKey);
      req.signal?.addEventListener('abort', stop);
      const additions = new Additions();
      running.set(req.sessionKey, additions);
      let ended: Ended;
      try {
        ended = yield* resuming(req.resume, LOST, (id) => attempt(req, p, id, snapshot, additions));
      } finally {
        running.delete(req.sessionKey);
        req.signal?.removeEventListener('abort', stop);
        if (req.signal?.aborted) await cleanup(req.sessionKey);
      }
      if (ended.sessionId) sealTranscript(records(p), p, ended.sessionId);
      const notes = req.workspace && readNotes(p.notes);
      if (notes) yield { type: 'notes', ...notes };
      if (ended.outcome === 'error') ended = { ...ended, error: tr`${ended.error} (runner log: ${p.runnerLog})` };
      yield ended;
    },
  };
}
