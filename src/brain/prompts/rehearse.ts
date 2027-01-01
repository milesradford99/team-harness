// Captures the prompt a bot really sends to the model (D-84): goes through a group chat, a task and a thread with the
// real session layer and the real agent, with the model replaced by a receiver that never answers.
// The conversation is kept in memory and gone afterwards; rules, notes and the tool catalog follow the present
// configuration, without fetching anything or changing the real ones.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Bot, createHarnessRepo, DEFAULT_SETUP, LOCAL } from '../../config/index.ts';
import type {
  ChannelAdapter,
  Executor,
  Identity,
  NoteBook,
  RepoShelf,
  ToolIndex,
  TurnRequest,
} from '../../contracts/index.ts';
import { backgroundProblem, createExecutor, openBackground, type RunIn, Snapshots } from '../../executor/index.ts';
import { createSystems } from '../../gateway/index.ts';
import { tr } from '../../lang/index.ts';
import { createNoteBook } from '../../memory/index.ts';
import { AccessHistory, createDesk, Grants } from '../../policy/index.ts';
import { SessionManager } from '../../session/index.ts';
import { commandsOf, guideText, systemText, TOOL_SYSTEM, ToolStore } from '../../tools/index.ts';
import { directRun, isDirectBot } from '../direct.ts';
import type { State } from '../state.ts';
import { type Ask, openReceiver } from './receiver.ts';

export const SCENES = { front: tr`Main chat`, task: tr`Background task`, topic: tr`Thread` };
export type Scene = keyof typeof SCENES;
/** A captured request; mine is the additional tools we gave in this turn. */
export interface Shot {
  ask: Ask;
  mine: string[];
}
/** What was captured for each scene, or why nothing was. */
export type Captured = Partial<Record<Scene, Shot | string>>;

/**
 * Once the agent is running, stops waiting for a request after this long: usually it takes less than 5 seconds, and
 * this is enough on a busy machine too.
 */
const LIMIT_MS = 45_000;
const PLACE = 'prompts';
const ME: Identity = { channel: PLACE, id: 'me', name: tr`Requester` };
const NOWHERE = 'http://127.0.0.1:9';

/** A channel that sends nothing to anyone. */
function silentChannel(): ChannelAdapter {
  let shown = 0;
  const none = { messages: [], cursor: undefined, omitted: 0 };
  return {
    name: PLACE,
    start: async () => {},
    send: async () => {},
    show: async () => `${++shown}`,
    open: async ({ space }) => ({ space, thread: 'task' }),
    link: () => undefined,
    space: async () => ({ name: tr`Example group`, external: false, members: [ME] }),
    supplement: async () => tr`(An example. The instructions each group wrote for itself go here.)`,
    history: async () => none,
    earlier: async () => ({ messages: [], next: undefined }),
    message: async () => undefined,
    download: () => Promise.reject(new Error(tr`There are no attachments`)),
    sendFile: async () => {},
    stop: async () => {},
  };
}

/** The example group can read all repositories registered now. */
function registerRepos({ db }: State, memory: DatabaseSync, space: string) {
  const grants = new Grants(memory, 'cli:prompts');
  grants.open(`${PLACE}:${space}`);
  grants.setAdmin(`${ME.channel}:${ME.id}`, true);
  const refs = new AccessHistory(db).current().flatMap(({ relation, subject, object }) => {
    const [, system = '', name = ''] = /^res:([^/]+)\/(.+)$/.exec(subject) ?? [];
    return relation === 'in' && object === 'set:business' && name && system !== TOOL_SYSTEM ? [{ system, name }] : [];
  });
  for (const system of new Set(refs.map((r) => r.system))) {
    const names = refs.filter((r) => r.system === system).map((r) => r.name);
    grants.register(system, names, []);
  }
}

/**
 * The prompt only says whether there are repositories, so an empty one stands in and the real ones are not fetched.
 */
function emptyShelf(dir: string, direct: Bot['settings']['direct']): RepoShelf {
  const mirror = join(dir, 'empty.git');
  for (const d of ['objects', 'refs/heads']) mkdirSync(join(mirror, d), { recursive: true });
  writeFileSync(join(mirror, 'HEAD'), 'ref: refs/heads/main\n');
  const list: RepoShelf['list'] = async (refs) => {
    const [ref] = refs.filter((r) => !direct?.dir || r.system === LOCAL);
    return { failed: [], repos: ref ? [{ ref, dir: 'projects/example', url: NOWHERE, mirror }] : [] };
  };
  return { list, prepare: (refs) => list(refs, []) };
}

function toolsNow({ db }: State): ToolIndex {
  const tools = new ToolStore(db).list().flatMap(({ tool, off }) => (off ? [] : [tool]));
  const systems = createSystems(db)
    .list()
    .flatMap(({ name, about, off }) => (about && !off ? [`${name}: ${about}`] : []));
  return {
    guide: (_key, _group, { look }) =>
      [systemText(systems), guideText(tools, look)].filter(Boolean).join('\n\n') || undefined,
    commands: () => commandsOf(tools),
  };
}

/**
 * Taking notes into use is not recorded in the database, so they are copied: reading notes gives new ones a number,
 * which must not be written to the real ones.
 */
function notesNow({ db }: State, memory: DatabaseSync, repo: ReturnType<typeof createHarnessRepo>): NoteBook {
  const book = createNoteBook({ db: memory, repo: { ...repo, refresh: async () => undefined } });
  const known = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'memory_notes'").get();
  for (const row of known ? db.prepare('SELECT * FROM memory_notes').all() : []) {
    const names = Object.keys(row);
    const marks = names.map(() => '?').join(', ');
    memory.prepare(`INSERT INTO memory_notes (${names.join(', ')}) VALUES (${marks})`).run(...Object.values(row));
  }
  return book;
}

/** Replaces the model's address with url; everything else follows the bot's configuration. */
function runAt(state: State, bot: Bot, url: string): RunIn {
  if (isDirectBot(bot)) {
    const team = { toolsUrl: NOWHERE, proxy: () => url, hosts: () => [], trust: '' };
    return { direct: { ...directRun(state.dataDir, bot.settings.direct), team, line: true, rehearse: url } };
  }
  const { name, images = false, effort, context } = bot.settings.model ?? { name: 'model' };
  // In the sandbox 127.0.0.1 is reached without the proxy, so it becomes 0.0.0.0, as for the model relay
  // (gateway/relay.ts).
  const modelUrl = url.replace('127.0.0.1', '0.0.0.0');
  const decider = {
    reachableHosts: [new URL(modelUrl).host],
    decide: async (r: { url: string }) =>
      r.url.startsWith(`${modelUrl}/`)
        ? ({ action: 'allow' } as const)
        : ({ action: 'deny', reason: tr`No network access while capturing prompts` } as const),
  };
  return { sandbox: { decider, modelUrl, toolsUrl: NOWHERE, model: name, images, effort, context } };
}

const sceneOf = ({ readTools, tools = [] }: TurnRequest): Scene =>
  readTools ? 'front' : tools.some((t) => t.name === 'message_task') ? 'task' : 'topic';

/** Starts an agent, waits for its first request and stops it. */
async function firstAsk(open: (url: string) => Executor, req: TurnRequest): Promise<Ask> {
  const receiver = await openReceiver();
  const executor = open(receiver.url);
  const stop = new AbortController();
  // Left over from an earlier interrupted run.
  await executor.discard(req.sessionKey);
  const over = (async () => {
    let why = '';
    for await (const e of executor.runTurn({ ...req, signal: stop.signal })) {
      if (e.type === 'ended') why = e.error ?? '';
    }
    return why;
  })();
  const late = AbortSignal.timeout(LIMIT_MS);
  const failed = Promise.withResolvers<never>();
  late.addEventListener('abort', () =>
    failed.reject(new Error(tr`The agent sent no request within ${LIMIT_MS / 1000} seconds`)),
  );
  over.then((why) => failed.reject(new Error(why || tr`The agent exited without sending a request`)), failed.reject);
  try {
    return await Promise.race([receiver.first, failed.promise]);
  } finally {
    stop.abort();
    await over.catch(() => {});
    receiver.close();
    await executor.discard(req.sessionKey);
  }
}

/**
 * An executor only for recording requests. It calls "start task" once in place of the model, otherwise the prompt of
 * the background task could not be seen.
 */
function recorder(open: (url: string) => Executor, got: Captured): Executor {
  return {
    ...open(NOWHERE),
    async *runTurn(req) {
      const scene = sceneOf(req);
      if (!(scene in got)) {
        got[scene] = tr`Nothing was captured`;
        // Pi's tool for asking back is added by the driver and is not in req.tools.
        const mine = [...(req.tools ?? []).map((t) => t.name), 'ask_user'];
        got[scene] = await firstAsk(open, req).then(
          (ask) => ({ ask, mine }),
          // The log is deleted with the session directory, so where it is is not mentioned.
          (e: Error) => e.message.replace(/（runner 日志：.*?）| \(runner log: .*?\)/, ''),
        );
        const start = req.tools?.find((t) => t.name === 'start_task');
        await start?.call({ title: 'Example task' });
      }
      yield { type: 'reply', text: 'Noted', notesRead: [] };
      yield { type: 'ended', sessionId: undefined, outcome: 'ok' };
    },
  };
}

/** One bot cannot be captured twice at the same time. */
export async function rehearse(state: State, bot: Bot): Promise<Captured> {
  const { dataDir } = state;
  // The session directory is named after it: the same bot always uses the same one, so what an interrupted run left is
  // removed the next time.
  const space = bot.id ?? 'first';
  const { agent = 'claude-code', harness, direct } = bot.settings;
  const memory = new DatabaseSync(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'th-prompts-'));
  const repo = harness ? createHarnessRepo({ dataDir, url: harness, token: async () => undefined }) : undefined;
  const snapshots = new Snapshots({ dataDir, log: () => {} });
  const extra = harness && repo ? { harness: { url: harness, docs: repo.docs, defaultSetup: DEFAULT_SETUP } } : {};
  const open = (url: string) =>
    createExecutor({ dataDir, agent, snapshots, projectsUrl: NOWHERE, run: runAt(state, bot, url), ...extra });
  const got: Captured = {};
  registerRepos(state, memory, space);
  const sessions = new SessionManager({
    ...{ db: memory, dataDir: dir, channel: silentChannel(), toolIndex: toolsNow(state) },
    desk: createDesk({ db: memory, direct: () => !!direct, onTicket: () => {} }),
    crew: { first: { executor: recorder(open, got), shelf: emptyShelf(dir, direct) }, others: {} },
    book: repo && notesNow(state, memory, repo),
    requests: () => 1,
    projects: { create: async () => undefined, discard: () => {} },
    watcher: { find: () => undefined, look: () => Promise.reject(new Error(tr`No code platform is connected`)) },
    pushed: () => false,
    // Only to see these tools. Registered under the name of the temporary directory, so real background tasks are out
    // of reach.
    background: (await backgroundProblem()) ? undefined : openBackground(dir, () => ({ probe: [] })),
  });
  const say = (thread: string) =>
    sessions.handlers.message({
      ...{ id: `m-${thread}`, thread: { space, thread }, sender: ME },
      ...{ text: 'This is a message from a user.', mentionsBrain: true },
    });
  try {
    say('');
    say('topic');
    await sessions.idle();
    return got;
  } finally {
    sessions.stop();
    memory.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
