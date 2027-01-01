// Acceptance: say something in the terminal, and the brain creates a session, the runner starts Claude Code with bypass
// inside srt (with a mock model), and the reply comes back to the terminal; it resumes after a brain restart, and
// within 3 seconds of killing the brain no processes are left.
// Also covers INV-07 (owner by channel) and INV-09 (no runaway processes, a single writer).
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root (Claude Code refuses bypass under root).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isRunning, processesWith, until, untilGone } from '../support/brain.ts';
import { Lab, rows, setupAccess } from '../support/lab.ts';

const lab = new Lab();
const { mock } = lab;
/**
 * The mock model's host is also connected as a system, for probing the way out (the sandbox cannot reach the upstream
 * model, only the brain's model relay).
 */
let probe: object;

/** A data directory with the default group enabled. */
function freshDataDir(): string {
  const d = lab.dir('test-');
  setupAccess(d, [probe], ['open terminal:main']);
  return d;
}

const startBrain = (dataDir: string) => lab.brain({ dataDir, user: 'alice' });

const topics = (dataDir: string) =>
  rows(dataDir, 'SELECT thread_key, session_key FROM topics').map((r) => ({
    threadKey: String(r.thread_key),
    sessionKey: String(r.session_key),
  }));

before(async () => {
  await lab.start();
  const { host } = new URL(lab.modelUrlInside);
  probe = {
    name: 'probe',
    hosts: [host],
    routes: [{ path: '/probe/:x', resource: 'probe' }],
    resources: ['probe'],
  };
  Object.assign(lab.scripts, {
    // Two threads go out at the same time: each request must belong to its own session, and forged identity headers
    // have no effect.
    egress: [
      {
        tool: 'Bash',
        input: {
          command: `sleep 1; curl -s -o /dev/null -w '%{http_code}' -H 'x-th-session: forged' ${lab.modelUrlInside}/probe/{{arg}}`,
          description: 'probe egress',
        },
      },
      { text: 'egress 完成' },
    ],
    // Looks from inside the sandbox: whether the environment hints at the IPC, and which sockets are visible.
    ipc: [
      {
        tool: 'Bash',
        input: {
          command: `env | grep -c NODE_CHANNEL; for f in /proc/[0-9]*/fd/*; do readlink "$f"; done 2>/dev/null | grep -o 'socket:\\[[0-9]*\\]' | sort -u`,
          description: 'probe ipc',
        },
      },
      { text: 'ipc 完成' },
    ],
    // A long tool call, for killing the brain or resuming concurrently during a turn.
    sleep: [
      { tool: 'Bash', input: { command: 'sleep 299.{{arg}}', description: 'long sleep' } },
      { text: 'sleep 完成' },
    ],
    // Looks something up in the conversation before this one.
    past: [{ tool: 'mcp__team__read_past', input: { keyword: '{{arg}}' } }, { text: '查到：{{result}}' }],
    // Takes long the first time and is quick after an interruption; a file in the working directory tells which time it
    // is.
    'sleep-once': [
      {
        tool: 'Bash',
        input: {
          command: 'test -e tried || { touch tried; sleep 299.{{arg}}; }; echo 好了',
          description: 'sleep once',
        },
      },
      { text: '这次做完了：{{result}}' },
    ],
  });
});

after(() => lab.close());

describe('how a turn starts, resumes and is cleaned up', { timeout: 180_000 }, () => {
  it('talks; resumes the last turn after a brain restart; a long conversation after a pause asks first, and a new one starts without the earlier one (D-130)', async () => {
    const dataDir = freshDataDir();
    const a = startBrain(dataDir);
    a.send('你好');
    await a.waitFor(/^\[main\] 机器人: 收到「你好」。这是我们的第 1 轮对话。$/);
    await a.waitFor(/^\[main\] 机器人: ✓ 已完成$/);
    a.kill('SIGTERM');
    await a.exited;

    const file = join(dataDir, 's', topics(dataDir)[0]?.sessionKey ?? '', 'context.json');
    const recorded = () => JSON.parse(readFileSync(file, 'utf8')) as { tokens: number; at: number };
    assert.ok(recorded().tokens > 0 && Date.now() - recorded().at < 60_000, 'written at every model request');
    const longAgo = () => writeFileSync(file, JSON.stringify({ tokens: 384_000, at: Date.now() - 2 * 3600_000 }));

    const b = startBrain(dataDir);
    b.send('还记得吗');
    // Turn 2: a new brain process resumed the same session, and the model received what the last turn said.
    await b.waitFor(/^\[main\] 机器人: 收到「还记得吗」。这是我们的第 2 轮对话。$/);
    await b.waitFor(/^\[main\] 机器人: ✓ 已完成$/);
    longAgo();
    b.send('接着说');
    await b.waitFor(/换新对话，还是接着原来的对话？/);
    b.send('/click reply:3 talk:new');
    await b.waitFor(/接着说」。这是我们的第 1 轮对话。$/);
    assert.ok(recorded().tokens < 384_000);
    await b.waitFor(/^\[main\] 机器人: ✓ 已完成$/);
    b.send('SCRIPT:past 还记得吗');
    await b.waitFor(/ sent to you\] 还记得吗$/);
    await b.waitFor(/ you\] 收到「还记得吗」。这是我们的第 2 轮对话。$/);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('INV-07: with two threads going out at once, the gateway records the right owner for each, and nothing in a request can forge an identity', async () => {
    const dataDir = freshDataDir();
    const brain = startBrain(dataDir);
    for (const t of ['a', 'b']) {
      brain.send(`/thread ${t}`);
      brain.send(`SCRIPT:egress ${t}`);
    }
    await brain.waitFor(/^\[a\] 机器人: egress 完成$/);
    await brain.waitFor(/^\[b\] 机器人: egress 完成$/);
    brain.kill('SIGTERM');
    await brain.exited;

    const keyOf = new Map(topics(dataDir).map((t) => [JSON.parse(t.threadKey)[2] as string, t.sessionKey]));
    assert.equal(keyOf.size, 2);
    assert.notEqual(keyOf.get('a'), keyOf.get('b'));
    const log = rows(dataDir, 'SELECT session_key, path, verdict FROM egress_log');
    for (const t of ['a', 'b']) {
      const probes = log.filter((r) => r.path === `/probe/${t}`);
      assert.ok(probes.length >= 1, `requests from thread ${t} should be judged by the gateway`);
      for (const r of probes)
        assert.equal(r.session_key, keyOf.get(t), `a request from thread ${t} was recorded under another session`);
    }
    // Model requests are judged one by one and belong to their own turns too.
    for (const t of ['a', 'b']) {
      assert.ok(log.some((r) => r.session_key === keyOf.get(t) && String(r.path).startsWith('/v1/messages')));
    }
    assert.ok(mock.requests.some((r) => r.path === '/probe/a'));
  });

  it('INV-07: processes in the sandbox cannot get the IPC channel between the brain and the runner', async () => {
    const dataDir = freshDataDir();
    const brain = startBrain(dataDir);
    brain.send('SCRIPT:ipc x');
    await brain.waitFor(/^\[main\] 机器人: ipc 完成$/);
    brain.kill('SIGTERM');
    await brain.exited;

    const [topic] = topics(dataDir);
    assert.ok(topic);
    const state = JSON.parse(readFileSync(join(dataDir, 's', topic.sessionKey, 'runner.json'), 'utf8'));
    assert.match(state.ipc, /^socket:\[\d+\]$/, 'the runner should record the socket of its end of the IPC channel');
    const seen = mock.requests.findLast((r) => r.script === 'ipc' && r.lastToolResult !== undefined)?.lastToolResult;
    assert.ok(seen, 'the model should receive the result of the probe in the sandbox');
    const [count, ...sockets] = seen.trim().split('\n');
    assert.equal(count, '0', `NODE_CHANNEL_* appeared in the environment of a sandboxed process:\n${seen}`);
    assert.ok(
      sockets.length > 0,
      `the probe should see the sandbox's own sockets, or this check means nothing:\n${seen}`,
    );
    assert.ok(!sockets.includes(state.ipc), `the runner's IPC channel ${state.ipc} can be reached in the sandbox`);
  });

  it('INV-09: within 3 seconds of killing the brain, no processes are left in the sandbox; after a restart it carries on to the end by itself, and the thread can go on', async () => {
    const dataDir = freshDataDir();
    const a = startBrain(dataDir);
    a.send('SCRIPT:sleep-once 4242');
    await until(() => isRunning('sleep 299.4242'), 60_000, 'sleep should be running in the sandbox');
    a.kill('SIGKILL');
    await a.exited;
    await new Promise((r) => setTimeout(r, 3000));
    assert.deepEqual(processesWith('sleep 299.4242'), [], 'a tool process in the sandbox is still alive');
    assert.deepEqual(processesWith(dataDir), [], 'there are still processes related to this data directory');

    const b = startBrain(dataDir);
    await b.waitFor(/^\[main\] 机器人: 服务重启过，已自动继续。$/);
    await b.waitFor(/^\[main\] 机器人: 这次做完了：好了$/);
    assert.ok(
      mock.requests.some((r) => r.raw?.includes('First check how far it got')),
      'the agent was told that it is carrying on',
    );
    b.send('继续');
    await b.waitFor(/^\[main\] 机器人: 收到「继续」。/);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('INV-09: killing the brain while the sandbox is starting leaves no socat of its bridge either', async () => {
    // A slow socat: the moment after srt started it and before it is recorded, usually only 0.1 seconds.
    const bin = lab.dir('slow-');
    const real = execFileSync('which', ['socat'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'socat'), `#!/bin/sh\nsleep 0.4\nexec ${real} "$@"\n`, { mode: 0o755 });
    const dataDir = freshDataDir();
    const a = lab.brain({ dataDir, user: 'alice', env: { PATH: `${bin}:${process.env.PATH}` } });
    a.send('你好');
    await until(() => processesWith(`UNIX-LISTEN:${dataDir}`).length > 0, 60_000, 'building the bridge');
    a.kill('SIGKILL');
    await a.exited;
    await untilGone(dataDir, 3000, '强杀之后没有残留');
  });

  it('the same for a normal stop (SIGTERM): not a task failure, and it carries on at the next start', async () => {
    const dataDir = freshDataDir();
    const a = startBrain(dataDir);
    a.send('SCRIPT:sleep-once 4343');
    await until(() => isRunning('sleep 299.4343'), 60_000, 'sleep should be running in the sandbox');
    a.kill('SIGTERM');
    await a.exited;
    assert.doesNotMatch(a.output, /✗/);

    const b = startBrain(dataDir);
    await b.waitFor(/^\[main\] 机器人: 这次做完了：好了$/);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('the database cannot be written: exits with the reason so that the system service restarts it, instead of retrying over and over; carries on to the end after recovery', async () => {
    const dataDir = freshDataDir();
    const a = startBrain(dataDir);
    a.send('第一句');
    await a.waitFor(/^\[main\] 机器人: ✓ 已完成$/);
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
    db.exec(`CREATE TRIGGER broken BEFORE UPDATE ON turns BEGIN SELECT RAISE(ABORT, 'disk is full'); END`);
    a.send('第二句');
    assert.equal(await Promise.race([a.exited, delay(20_000, '没有退出')]), 1);
    assert.match(a.errors, /disk is full/);
    db.exec('DROP TRIGGER broken');
    db.close();

    const b = startBrain(dataDir);
    await b.waitFor(/收到「[^」]*第二句/);
    b.kill('SIGTERM');
    await b.exited;
  });

  it('INV-09: with two brain processes on the same thread, the second is refused', async () => {
    const dataDir = freshDataDir();
    const a = startBrain(dataDir);
    a.send('SCRIPT:sleep 5151');
    await until(() => processesWith('sleep 299.5151').length > 0, 60_000, "the first brain's turn should be running");

    const b = startBrain(dataDir);
    b.send('我也想用这个话题');
    await b.waitFor(/^\[main\] 机器人: 该话题的会话已被接管，任务未执行。请在会话交还后重新提交。$/);
    assert.ok(processesWith('sleep 299.5151').length > 0, "the second brain should not interrupt the first one's turn");
    b.kill('SIGTERM');
    a.kill('SIGTERM');
    await Promise.all([a.exited, b.exited]);
    await until(() => processesWith(dataDir).length === 0, 5000, 'no processes should be left after exiting');
  });
});
