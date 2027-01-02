// Setup for the channel contract tests: one "driver" each for the terminal and Feishu, with the test playing the users
// from one script; on the brain's side, a real session layer and permission tables with a fake executor.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createFeishuBots, createTerminalChannel } from '../../src/channels/index.ts';
import type {
  AccessDesk,
  Addition,
  Authorizer,
  BackgroundJobs,
  ChangeHead,
  ChangeState,
  ChangeWatcher,
  ChannelAdapter,
  ComputerDesk,
  Executor,
  Identity,
  LastContext,
  NoteBook,
  OutFile,
  PastEntry,
  PressResult,
  Question,
  ResourceRef,
  TaskPageDesk,
  TextFile,
  TurnEvent,
  TurnRequest,
} from '../../src/contracts/index.ts';
import { createDesk, Grants } from '../../src/policy/index.ts';
import { type AccountDesk, type KeepReport, type Outages, SessionManager } from '../../src/session/index.ts';
import { APP_ID, APP_SECRET, MockFeishu } from './mock-feishu.ts';
import { run } from './mock-feishu-announcements.ts';
import { unionId } from './mock-feishu-apps.ts';

export const APPROVER = 'ops-carol';
export const REPO: ResourceRef = { system: 'forge', name: 'acme/order-service' };
/** A newly opened pull request on the fake code platform. */
export const OPEN: ChangeState = {
  state: 'open',
  checks: 'running',
  head: { sha: 'aaa1', branch: 'fix/page' },
  conflict: false,
  feedback: [],
};
const dirs: string[] = [];
/** Test files call this at the end to delete temporary directories. */
export const removeDirs = () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
};

export const until = async (what: string, ok: () => boolean, ms = 10_000) => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) assert.fail(`waited ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/**
 * Waits until this turn is stopped. On a busy machine it may have been stopped before reaching the executor, and then
 * no abort event comes.
 */
/** Pretend every task stopped hours ago. */
export const longAgo = (db: DatabaseSync, hours: number) =>
  db
    .prepare(
      'UPDATE turns SET ended_at = ? WHERE ended_at IS NOT NULL AND thread_key IN (SELECT thread_key FROM tasks)',
    )
    .run(new Date(Date.now() - hours * 3600_000).toISOString());

export const stopped = (r: TurnRequest) =>
  new Promise<void>((done) => {
    if (r.signal?.aborted) return done();
    r.signal?.addEventListener('abort', () => done());
  });

/**
 * A fake executor: records each turn's request and its start and end, and answers with the requester's name. Words in
 * the command decide what it does:
 * `sleep=ms` takes a while (and can be stopped); `steps` lists steps and then writes the answer bit by bit; `fail-once`
 * fails the first time and works when continued or resumed after a restart; `pr` puts a PR link in the answer; `stuck`
 * never ends, and `stuck-once` can finish when resumed after a service restart; `hear` waits for an addition before
 * going on, `deaf` accepts one but never reads it, and `deaf-once` reads it only after a service restart; `bg` answers
 * first, then waits for a background job that never ends, and carries on only after reading an addition; a woken turn
 * does not wait again.
 */
export type Played = string | Question[] | { said: string; questions: Question[] } | undefined;
class FakeExecutor implements Executor {
  readonly agent = 'fake';
  readonly canReadOnly = true;
  /** Direct: stays on the server and reaches the requester's computer. */
  reaches = false;
  readonly blind = undefined;
  background: ((sessionKey: string) => string) | undefined;
  /** Every turn that starts from now on never ends. */
  hang = false;
  /** When set, every later turn fails halfway with these words. */
  broken = '';
  /** The failure is because the plan's quota ran out, and it resets at this time (ms). */
  resetsAt: number | undefined;
  /** What to do for the agent at the start of every turn, such as calling the tools given to that turn. */
  act: ((req: TurnRequest) => Promise<void>) | undefined;
  /**
   * Plays the whole turn for the agent: returns its answer or the question it asks back; undefined means follow the
   * words in the command.
   */
  play: ((req: TurnRequest) => Promise<Played>) | undefined;
  /** Files in the notes directory when a task played by play ends. */
  wrote: TextFile[] = [];
  /** Whether a turn played by play reads what is handed in halfway. */
  heeds = true;
  /** Additions handed in, and who is waiting for them. */
  readonly added: { sessionKey: string; a: Addition }[] = [];
  #accepting = new Set<string>();
  readonly turns: (TurnRequest & { start: number; end?: number })[] = [];
  transcript = () => 'ok' as const;
  /** How long a session's conversation is and when it was last used; missing unless a test sets it. */
  readonly contexts = new Map<string, LastContext>();
  lastContext = (sessionKey: string) => this.contexts.get(sessionKey);
  /** What is in the record of an earlier conversation, by its session id. */
  readonly records = new Map<string, PastEntry[]>();
  past = (_: string, sessionId: string) => this.records.get(sessionId) ?? [];
  async *runTurn(req: TurnRequest): AsyncIterable<TurnEvent> {
    const rec: TurnRequest & { start: number; end?: number } = { ...req, start: Date.now() };
    this.turns.push(rec);
    this.#accepting.add(req.sessionKey);
    // One that starts over gets a session of its own, like with a real agent.
    const over = req.resume ? 0 : this.turns.filter((t) => t.sessionKey === req.sessionKey && !t.resume).length - 1;
    const sessionId = req.resume ?? `s-${req.sessionKey}${over ? `-${over}` : ''}`;
    const has = (word: string) => req.prompt.includes(word);
    yield { type: 'session', sessionId };
    await this.act?.(req);
    if (this.broken) {
      rec.end = Date.now();
      this.#accepting.delete(req.sessionKey);
      const when = this.resetsAt === undefined ? {} : { spent: { resetsAt: this.resetsAt } };
      yield { type: 'ended', sessionId, outcome: 'error', error: 'broken', said: this.broken, ...when };
      return;
    }
    const played = await this.play?.(req);
    if (played !== undefined && !req.signal?.aborted) {
      rec.end = Date.now();
      this.#accepting.delete(req.sessionKey);
      const added = this.added.filter((x) => x.sessionKey === req.sessionKey);
      if (this.heeds) for (const { a } of added) yield { type: 'heard', id: a.id };
      const text = typeof played === 'string' ? played : 'said' in played ? played.said : undefined;
      if (text !== undefined) yield { type: 'reply', text, notesRead: [] };
      if (typeof played !== 'string') yield { type: 'asked', questions: 'said' in played ? played.questions : played };
      if (this.wrote.length && !req.readTools)
        yield { type: 'notes', files: this.wrote, names: this.wrote.map((f) => f.path) };
      yield { type: 'ended', sessionId, outcome: 'ok' };
      return;
    }
    if (has('many')) {
      const steps = Array.from({ length: 12 }, (_, i) => ({
        text: `第 ${i + 1} 步`,
        state: i < 11 ? ('done' as const) : ('doing' as const),
      }));
      yield { type: 'progress', now: '正在做第 12 步', steps };
    } else if (has('steps')) {
      yield {
        type: 'progress',
        now: '正在看分页',
        steps: [
          { text: '看分页的写法', state: 'doing' },
          { text: '写测试', state: 'todo' },
        ],
      };
      for (const text of ['翻页', '翻页时少', '翻页时少了一条']) {
        await new Promise((r) => setTimeout(r, 700));
        yield { type: 'writing', text };
      }
    }
    if (has('bg') && !has('The original command:')) {
      yield { type: 'reply', text: '第一版已经改好', notesRead: [] };
      yield { type: 'background', tasks: ['跑全量测试'] };
      while (!this.added.length && !req.signal?.aborted) await delay(20);
      if (!req.signal?.aborted) yield { type: 'background', tasks: [] };
    }
    while (has('hear') && !this.added.length && !req.signal?.aborted) await delay(20);
    const deaf = has('deaf') && !(has('deaf-once') && has('The service restarted'));
    if (!deaf) for (const { a } of this.added) yield { type: 'heard', id: a.id };
    const again = has('The last run stopped before the task was finished');
    const ms = again ? 0 : Number(/sleep=(\d+)/.exec(req.prompt)?.[1] ?? 0);
    if (this.hang || (has('stuck') && !(has('stuck-once') && has('The service restarted'))))
      await new Promise(() => {});
    await delay(ms, undefined, { signal: req.signal as AbortSignal }).catch(() => {});
    rec.end = Date.now();
    this.#accepting.delete(req.sessionKey);
    if (req.signal?.aborted) {
      yield { type: 'ended', sessionId, outcome: 'stopped' };
      return;
    }
    if (has('fail-once') && !again && !has('The service restarted')) {
      yield {
        type: 'ended',
        sessionId,
        outcome: 'error',
        error: 'ECONNRESET /tmp/x.log',
        said: '模型服务无响应，请稍后重试',
      };
      return;
    }
    const link = has('pr') ? '\n\n改动在 https://forge.test/acme/order-service/pull/7' : '';
    yield { type: 'reply', text: `答复 ${req.commander.name}：第 ${this.turns.length} 轮${link}`, notesRead: [] };
    yield { type: 'ended', sessionId, outcome: 'ok' };
  }
  interject(sessionKey: string, a: Addition) {
    if (this.#accepting.has(sessionKey)) this.added.push({ sessionKey, a });
    return this.#accepting.has(sessionKey);
  }
  async cleanup() {
    return 0;
  }
  async discard() {}
  /** One inbox directory per session. */
  readonly #inboxes = new Map<string, string>();
  inbox(sessionKey: string): string {
    const dir = this.#inboxes.get(sessionKey) ?? mkdtempSync(join(tmpdir(), 'th-inbox-'));
    if (!this.#inboxes.has(sessionKey)) dirs.push(dir);
    this.#inboxes.set(sessionKey, dir);
    return dir;
  }
  /** Files the agent placed to be sent. */
  files: OutFile[] = [];
  outgoing = () => [...this.files];
  settle(_: string, file: OutFile) {
    this.files = this.files.filter((f) => f !== file);
  }
  clearFiles() {
    return false;
  }
}

/**
 * How a channel plays the users in tests. thread is a name chosen by the test, which the driver maps to a thread in the
 * channel.
 * A few names are fixed: `chat` is the group's main chat, `dm:<person>` is their private chat with the bot, and `task1`
 * is the first thread the bot opened, written `dm:<person>/task1` in a private chat.
 */
export interface Driver {
  readonly adapter: ChannelAdapter;
  /** Sends a message in thread; the first use of a name opens a new thread. */
  say(thread: string, user: string, text: string, mention: boolean): Promise<void>;
  /** Another bot posts something in the group's main chat, in Feishu a card. ageMs: how long ago, where that can be played. */
  post(bot: string, text: string, ageMs?: number): Promise<void>;
  /** Speaks in the main chat place while quoting a card: the latest one containing card. */
  quote(place: string, user: string, card: string, text: string): Promise<void>;
  /** Sets the instructions of the group, in Feishu its announcement; empty removes them. One line, since the terminal reads line by line. */
  supplement(text: string): void;
  /** The platform delivers the last message again (only for channels that do so). */
  redeliverLast?(): void;
  /**
   * user clicks the latest card with this button in where (a thread's name, or the user's own private chat); returns
   * the feedback the person sees. picked: what is chosen in the form that the button submits; a string is typed instead.
   */
  click(
    where: string | { dm: string },
    user: string,
    button: string,
    picked?: Record<string, string[] | string>,
  ): Promise<string>;
  /**
   * What the brain said in thread: every printed line in the terminal, and the current state of every message in
   * Feishu.
   */
  brainTexts(thread: string): string[];
  /** The current state of the brain's private card to user, or an empty string without one. */
  dm(user: string): string;
  /** Everything the terminal printed; other channels have none. */
  printed?(): string;
  close(): void;
}

function terminalDriver(): Driver {
  const input = new PassThrough();
  const output = new PassThrough();
  let out = '';
  output.on('data', (b: Buffer) => {
    out += b.toString('utf8');
  });
  const adapter = createTerminalChannel({ input, output, user: 'nobody' });
  const line = (l: string) => input.write(`${l}\n`);
  const labelOf = (place: string) => place.replace(/^dm:/, '私聊 ');
  const go = (place: string, user: string) => {
    line(`/as ${user}`);
    line(place.startsWith('dm:') ? '/private' : '/chat');
    const topic = place.startsWith('dm:') ? place.split('/')[1] : place;
    if (topic && topic !== 'chat') line(`/thread ${topic}`);
  };
  return {
    adapter,
    printed: () => out,
    async say(thread, user, text, mention) {
      go(thread, user);
      line(mention ? text : `/say ${text}`);
    },
    async post(bot, text) {
      line('/chat');
      line(`/bot ${bot} ${text}`);
    },
    supplement(text) {
      line('/chat');
      line(`/supplement ${text}`);
    },
    async quote(place, user, card, text) {
      const lines = out.split('\n');
      const at = lines.findLastIndex((l) => l.startsWith(`[${labelOf(place)}] 机器人`) && l.includes(card));
      // The card's ID is in the hint on the buttons and the task's line, above the status line.
      const id = lines
        .slice(0, at + 1)
        .findLast((l) => l.startsWith(`[${labelOf(place)}]`) && /\/(click reply|quote task):/.test(l));
      assert.ok(id, `a card containing "${card}" in ${place}`);
      go(place, user);
      line(`/quote ${/\/(?:click|quote) (\S+)/.exec(id)?.[1]} ${text}`);
    },
    async click(where, user, button, picked = {}) {
      const place = typeof where === 'string' ? labelOf(where) : `私聊 ${where.dm}`;
      const re = /^\[(.+?)\] .*：\/click (\S+) (\S+)(?: .*)?$/;
      const hit = out
        .split('\n')
        .map((l) => re.exec(l))
        .findLast((m) => m?.[1] === place && m[3] === button);
      assert.ok(hit, `the button ${button} in ${place}`);
      const from = out.length;
      line(`/as ${user}`);
      const chosen = Object.entries(picked).map(([name, v]) =>
        typeof v === 'string' ? ` ${name}="${v}"` : ` ${name}=${v.join(',')}`,
      );
      line(`/click ${hit[2]} ${button}${chosen.join('')}`);
      const answer = new RegExp(`提示（给 ${user}）: (.*)`);
      await until('the terminal prints the feedback to a card click', () => answer.test(out.slice(from)));
      return (answer.exec(out.slice(from)) as RegExpExecArray)[1] as string;
    },
    dm: (user) =>
      out
        .split('\n')
        .filter((l) => l.startsWith(`[私聊 ${user}]`))
        .join('\n'),
    brainTexts: (thread) =>
      out
        .split('\n')
        .filter((l) => l.startsWith(`[${labelOf(thread)}] 机器人`))
        .map((l) => l.replace(/^[^:]*: /, '')),
    close: () => input.end(),
  };
}

export async function feishuDriver(
  o: { pingIntervalSec?: number; stream?: boolean; helper?: { id: string; secret: string; name: string } } = {},
): Promise<Driver & { mock: MockFeishu }> {
  const mock = await MockFeishu.start();
  if (o.pingIntervalSec) mock.pingIntervalSec = o.pingIntervalSec;
  const chat = 'oc_team';
  mock.members.set(chat, [
    ['ou_qa', 'qa-amy'],
    ['ou_pm', 'pm-bob'],
    ['ou_carol', APPROVER],
  ]);
  const ids: Record<string, string> = { 'qa-amy': 'ou_qa', 'pm-bob': 'ou_pm', [APPROVER]: 'ou_carol' };
  const threads = new Map<string, string>();
  let last: unknown;
  const topicOf = (place: string) => {
    const n = /(?:^|\/)task(\d+)$/.exec(place)?.[1];
    return n ? mock.opened[Number(n) - 1] : threads.get(place);
  };
  /** Which chat the main chat of this place is; none inside a thread. */
  const mainOf = (place: string) => {
    const dm = /^dm:([^/]+)$/.exec(place)?.[1];
    return dm ? `p2p_${ids[dm] ?? dm}` : place === 'chat' ? chat : undefined;
  };
  const placeOf = (place: string) => {
    const main = mainOf(place);
    return main ? mock.main(main) : mock.thread(topicOf(place) ?? '-');
  };
  // Shorter timeouts and backoff, so retries finish within seconds; the 1-second ping timeout goes with pingIntervalSec
  // to test a half-dead connection (the SDK restarts the timer at every ping, so the timeout must be shorter than the
  // ping interval to trigger).
  const tuning = { timeoutMs: 1000, backoffMs: 50, pingTimeoutSec: 1 };
  const shared = {
    domain: mock.url,
    log: (m: string) => process.env.TH_TEST_LOG && console.error(m),
    tuning,
    ...(o.stream === undefined ? {} : { stream: o.stream }),
  };
  const { helper } = o;
  if (helper) mock.addApp(helper);
  const adapter = createFeishuBots({
    first: { ...shared, appId: APP_ID, appSecret: APP_SECRET },
    others: helper ? [{ ...shared, appId: helper.id, appSecret: helper.secret, name: () => helper.name }] : [],
  });
  return {
    mock,
    adapter,
    async say(thread, user, text, mention) {
      const threadId = topicOf(thread);
      const main = mainOf(thread);
      const isPrivate = thread.startsWith('dm:');
      const how = { topicless: !!main, private: isPrivate, ...(threadId ? { threadId } : {}) };
      // Nobody uses an @ in a private chat.
      const { message } = mock.say({ chat, user: ids[user] ?? user, text, mention: mention && !isPrivate, ...how });
      if (!threadId && !main) threads.set(thread, message.thread_id as string);
      last = message;
    },
    async post(bot, text, ageMs = 0) {
      const raw = { type: 'interactive', content: { header: { title: { tag: 'plain_text', content: text } } } };
      last = mock.say({ chat, user: bot, text, bot: true, topicless: true, raw, ageMs }).message;
    },
    supplement: (text) => mock.announcements.set(chat, text ? [{ text: run(text) }] : []),
    async quote(place, user, card, text) {
      const shown = placeOf(place).findLast((m) => m.msg_type === 'interactive' && mock.cardOf(m).includes(card));
      assert.ok(shown, `a card containing "${card}" in ${place}`);
      const isPrivate = place.startsWith('dm:');
      const how = { private: isPrivate, mention: !isPrivate, quote: shown.message_id };
      mock.say({ chat, user: ids[user] ?? user, text, ...how });
    },
    redeliverLast() {
      const m = last as { message_id: string };
      // Without an acknowledgement, the platform delivers the same event again with the same message ID. This time in
      // two frames, to check that fragments are joined too.
      const again = mock.messages.find((x) => x.message_id === m.message_id);
      assert.ok(again);
      const event = {
        schema: '2.0',
        header: { event_id: `ev_${again.message_id}`, event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_id: { open_id: again.sender.id, union_id: unionId(again.sender.id) }, sender_type: 'user' },
          message: {
            ...again,
            message_type: again.msg_type,
            content: again.body.content,
            mentions: (again.mentions ?? []).map((x) => ({ key: x.key, id: { open_id: x.id }, name: x.name })),
          },
        },
      };
      mock.push(event, { fragments: 2 });
    },
    async click(where, user, button, picked) {
      const place = typeof where === 'string' ? placeOf(where) : mock.dm(ids[where.dm] ?? where.dm);
      const sent = place.findLast(
        (m) => m.msg_type === 'interactive' && mock.cardOf(m).includes(`"th_button":"${button}"`),
      );
      assert.ok(sent, `a card with the button ${button}`);
      return mock.clickButton(ids[user] ?? user, sent.message_id, button, picked);
    },
    dm: (user) => {
      const m = mock.dm(ids[user] ?? user).at(-1);
      return m ? mock.cardOf(m) : '';
    },
    brainTexts: (thread) => mock.textsOf(placeOf(thread)),
    close: () => {
      void adapter.stop();
      mock.close();
    },
  };
}

export async function setup(
  make: () => Driver | Promise<Driver>,
  o: {
    opened?: boolean;
    remindAfterMs?: number;
    watcher?: ChangeWatcher;
    pushed?: (sessionKey: string, head: ChangeHead) => boolean;
    frontLimitMs?: number;
    taskPage?: TaskPageDesk;
    outages?: Outages;
    accounts?: AccountDesk;
    retryAfterMs?: number[];
    runNoticeMs?: number;
    /** The ID of the second bot, which uses the same executor as the first. */
    helper?: string;
    /** With it the bot counts as direct, and background jobs are available in tasks (D-102). */
    background?: BackgroundJobs;
    /** Which bot is direct; none means all are sandboxed. */
    direct?: string;
    /** Notes when a Harness repository is connected. */
    book?: NoteBook;
    /** Clicks on the service's own cards to admins. */
    press?: (card: string, button: string, by: Identity) => PressResult | undefined;
    /** Keeps the bug reports an agent writes (D-136). */
    keepReport?: KeepReport;
    /** Members' computers, with the clicks on their cards. */
    computers?: ComputerDesk & {
      press(...click: [card: string, button: string, by: Identity]): PressResult | undefined;
    };
  } = {},
) {
  const { DatabaseSync } = await import('node:sqlite');
  const d = await make();
  const dataDir = mkdtempSync(join(tmpdir(), 'th-contract-'));
  dirs.push(dataDir);
  const executor = new FakeExecutor();
  if (o.background) executor.background = (key) => `/work/${key}`;
  const db = new DatabaseSync(':memory:');
  const grants = new Grants(db, 'cli:test');
  grants.register(REPO.system, [REPO.name], []);
  for (const who of [`terminal:${APPROVER}`, 'feishu:on_carol']) grants.setAdmin(who, true);
  if (o.opened !== false) for (const g of ['terminal:main', 'feishu:oc_team']) grants.open(g);
  const access: AccessDesk & Authorizer = createDesk({
    db,
    direct: (bot) => bot !== undefined && bot === o.direct,
    adminCards: (...click) => o.computers?.press(...click) ?? o.press?.(...click),
    onTicket: (t, notice, turnId) => sessions.announce(t, notice, turnId),
  });
  const none = async () => ({ repos: [], failed: [] });
  const shelf = { prepare: none, list: none };
  const crewOf = (executor: FakeExecutor, helper = o.helper, direct = o.direct) => {
    /**
     * The direct one has no sandbox and cannot guarantee read-only; everything else is the same, and its turns are
     * recorded in the same place.
     */
    const bare = new Proxy(executor, {
      get(of, key) {
        const v = key === 'canReadOnly' ? false : Reflect.get(of, key, of);
        return typeof v === 'function' ? v.bind(of) : v;
      },
    });
    const { outages, accounts, computers } = o;
    const first = { executor, shelf, outages, accounts, computers };
    return { first, others: helper ? { [helper]: { executor: direct ? bare : executor, shelf } } : {} };
  };
  /** A new brain process takes over the same database; with another lock directory, the old process counts as dead. */
  const start = (dir: string, version = '1', helper = o.helper) =>
    new SessionManager({
      db,
      dataDir: dir,
      crew: crewOf(executor, helper),
      requests: () => 0,
      channel: d.adapter,
      desk: access,
      log: (m) => process.env.TH_TEST_LOG && console.error(m),
      watcher: o.watcher ?? {
        find: () => undefined,
        look: () => Promise.reject(new Error('no code platform is connected')),
      },
      pushed: o.pushed ?? (() => false),
      ...{ background: o.background, book: o.book, keepReport: o.keepReport },
      projects: { create: () => Promise.resolve(undefined), discard: () => {} },
      toolIndex: { guide: () => undefined, commands: () => ({}) },
      version,
      taskPage: o.taskPage,
      ...{ lookEveryMs: 50, supplementMs: 0 },
      frontLimitMs: o.frontLimitMs,
      ...{ retryAfterMs: o.retryAfterMs, runNoticeMs: o.runNoticeMs },
      ...(o.remindAfterMs === undefined ? {} : { remindAfterMs: o.remindAfterMs }),
    });
  const sessions = start(dataDir);
  await d.adapter.start(sessions.handlers);
  /** The nth turn wants to write to a repository without permission. Returns what the agent is told. */
  const wantsWrite = (n: number): string => {
    const { sessionKey, turnId, commander } = executor.turns[n] as TurnRequest;
    const need = { kind: 'resource', ref: REPO, access: 'write' } as const;
    const v = access.authorize({ sessionKey, turnId, commander, need, request: 'git push' });
    assert.ok(v.decision === 'deny' && v.ticket, 'missing write permission should open a request');
    return v.reason;
  };
  let restarts = 0;
  return {
    d,
    db,
    grants,
    access,
    executor,
    sessions,
    /** For changing the configuration: another executor and every bot that uses it (D-109). */
    another: () => {
      const executor = new FakeExecutor();
      return { executor, crew: crewOf(executor) };
    },
    wantsWrite,
    /** alone: the second bot was deleted. */
    restart: (version?: string, alone = false) =>
      start(join(dataDir, `again${++restarts}`), version, alone ? '' : undefined),
  };
}

export const drivers: [string, () => Driver | Promise<Driver>][] = [
  ['终端', terminalDriver],
  ['飞书', feishuDriver],
];
