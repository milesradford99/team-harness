// Scenario: task records in the admin console. The real Claude Code and Pi (sandboxed, with a mock model) run several
// turns, and the page shows them from start to end:
// the message received, tools with their parameters and results, what subagents did, and the final answer; work in
// progress shows too.
// After the main chat gets a new session, earlier progress is kept for 30 days, and the new session itself cannot read
// it (D-69).
// The agent can change the record files: a link to somewhere else is not followed (INV-01), a changed one says so
// (INV-05), and HTML in it is only text.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, CLI, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { Lab, rows, setupAccess, TURN_END, turn } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab();
let path = '';
const webs: WebClient[] = [];

before(async () => {
  await lab.start();
  path = agentPath(lab);
  const steps = (tool: string) => [
    { tool, input: { command: 'echo "<b>out-$((40+2))</b>"', description: '查一下' } },
    { tool, input: { command: 'sleep 5.{{arg}}' } },
    { text: '**结论**：<img src=x> 找到了' },
  ];
  Object.assign(lab.scripts, {
    'look-claude-code': steps('Bash'),
    'look-pi': steps('bash'),
    split: [
      {
        tool: 'Agent',
        input: {
          description: '分头查',
          subagent_type: 'general-purpose',
          prompt: 'SCRIPT:inner',
          run_in_background: false,
        },
      },
      { text: '汇总好了' },
    ],
    inner: [{ tool: 'Bash', input: { command: 'echo in-$((50+5))', description: '里面' } }, { text: '里面查完了' }],
  });
});
after(async () => {
  for (const w of webs) await w.stop();
  await lab.close();
});

function start(agent: 'claude-code' | 'pi') {
  const dataDir = lab.dir('rec-');
  setupAccess(dataDir, [], ['open terminal:main']);
  const b = lab.brain({ dataDir, user: 'alice', env: { PATH: path }, settings: { agent } });
  return { dataDir, b };
}
/** A data directory that has run tasks opens the admin console directly. */
async function open(dataDir: string) {
  const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
  webs.push(web);
  return web;
}
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
const keyOf = (dataDir: string) => String(rows(dataDir, 'SELECT session_key AS k FROM topics')[0]?.k);

function transcript(dataDir: string, dir: string): string {
  const root = join(dataDir, 's', keyOf(dataDir), 'cfg', dir);
  const [folder = ''] = readdirSync(root);
  return join(root, folder, readdirSync(join(root, folder)).find((f) => f.endsWith('.jsonl')) ?? '');
}

describe('task records in the admin console', { timeout: 300_000 }, () => {
  for (const [agent, tool, dir, mark] of [
    ['claude-code', 'Bash', 'projects', '6161'],
    ['pi', 'bash', 'sessions', '6262'],
  ] as const) {
    it(`${agent}: everything from the message to the answer shows, also while running; HTML is only text; a link is not followed, and a changed record says so`, async () => {
      const { dataDir, b } = start(agent);
      await turn(b, '先问一句');
      const from = b.output.length;
      b.send(`SCRIPT:look-${agent} ${mark} 看看`);
      await until(() => processesWith(`sleep 5.${mark}`).length > 0, 60_000, 'step 2 is running');
      const web = await open(dataDir);
      const key = keyOf(dataDir);
      const live = await web.open(`sessions/${key}`);
      assert.match(live.body, /data-poll="part\/record\?turn=2"/);
      assert.match(text(live.body), new RegExp(`结果 <b>out-42</b> .*${tool} sleep 5.${mark} 运行中`));
      assert.match(text(await web.part('record?turn=2')), /正在执行/);
      await b.waitFor(TURN_END, 60_000, from);
      assert.equal((await web.moved('record?turn=2')).at, `sessions/${key}?turn=2`);

      await turn(b, '还有吗');
      const page = (await web.open(`sessions/${key}`)).body;
      assert.match(
        text(page),
        new RegExp(
          `alice .*先问一句 .*系统提示.*alice .*SCRIPT:look-${agent} ${mark} 看看 .*${tool} 查一下 .*echo "<b>out-\\$.*<b>out-42</b>.*结论 ：<img src=x> 找到了.*还有吗.*收到「还有吗」`,
        ),
      );
      assert.ok(!page.includes('<b>out-42') && !page.includes('<img src=x'), 'the HTML has no effect');
      assert.match(page, /<b>结论<\/b>/);
      assert.match(text((await web.open('sessions')).body), /先问一句 最近：还有吗/);
      await stop(b);

      const file = transcript(dataDir, dir);
      const old = readFileSync(file, 'utf8');
      writeFileSync(file, old.replaceAll('out-42', 'out-43'));
      assert.match(text((await web.open(`sessions/${key}`)).body), /记录在任务结束后被修改过.*out-43/);

      const outside = join(lab.dir('out-'), 'x.jsonl');
      writeFileSync(outside, old.replaceAll('out-42', 'LEAKED'));
      renameSync(file, `${file}.bak`);
      symlinkSync(outside, file);
      const refused = text((await web.open(`sessions/${key}`)).body);
      assert.match(refused, /部分过程记录无法显示.*看看.*没有找到这个任务的过程记录/);
      assert.match(refused, /结论 ：<img src=x> 找到了/, 'the saved answer is still there');
      assert.doesNotMatch(refused, /LEAKED/);
    });
  }

  for (const [agent, read, list] of [
    ['claude-code', 'Read', (at: string) => ({ tool: 'Glob', input: { pattern: '**/*', path: at } })],
    ['pi', 'read', (at: string) => ({ tool: 'ls', input: { path: at } })],
  ] as const) {
    it(`${agent}: after the main chat gets a new session, earlier progress still shows and the new session cannot read it; it is deleted after 30 days, leaving only the saved answers`, async () => {
      const { dataDir, b } = start(agent);
      const past = join(dataDir, 'past');
      const name = agent === 'pi' ? 'path' : 'file_path';
      Object.assign(lab.scripts, {
        [`front-old-${agent}`]: [{ tool: read, input: { [name]: 'AGENTS.md' } }, { text: '昨天说的' }],
        [`front-new-${agent}`]: [list(past), { text: '今天说的' }],
      });
      b.send('/chat');
      await turn(b, `SCRIPT:old-${agent}`);
      const old = keyOf(dataDir);
      const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
      db.exec("UPDATE topics SET renewed_at = '2020-01-01T00:00:00.000Z'");
      db.close();
      await turn(b, `SCRIPT:new-${agent}`);
      await until(() => !existsSync(join(dataDir, 's', old)), 10_000, 'the old directory is deleted');
      const [chat = ''] = readdirSync(past);
      const [at = ''] = readdirSync(join(past, chat));
      const seen = lab.mock.requests.findLast((r) => r.script === `front-new-${agent}`)?.lastToolResult;
      assert.ok(seen && !seen.includes(chat), `the new session cannot read the old record: ${seen}`);

      const web = await open(dataDir);
      const url = `sessions/${keyOf(dataDir)}`;
      const both = new RegExp(
        `SCRIPT:old-${agent} .*${read} .*No Harness repository is configured.*昨天说的.*SCRIPT:new-${agent} .*今天说的`,
      );
      const page = text((await web.open(url)).body);
      assert.match(page, both);
      assert.doesNotMatch(page, /没有找到这个任务的过程记录|被修改过/);
      await stop(b);

      const day = 24 * 3600_000;
      const aged = (days: number) => join(past, chat, String(Date.now() - days * day));
      renameSync(join(past, chat, at), aged(29));
      const again = lab.brain({ dataDir, user: 'alice', env: { PATH: path }, settings: { agent } });
      await until(() => /已启动/.test(again.errors), 20_000, 'started up');
      assert.match(text((await web.open(url)).body), both, 'not 30 days yet, so still there');
      await stop(again);
      const [kept = ''] = readdirSync(join(past, chat));
      renameSync(join(past, chat, kept), aged(31));
      const later = lab.brain({ dataDir, user: 'alice', env: { PATH: path }, settings: { agent } });
      await until(() => readdirSync(join(past, chat)).length === 0, 20_000, 'deleted when it expires');
      await stop(later);
      assert.match(text((await web.open(url)).body), /昨天说的.*没有找到这个任务的过程记录.*今天说的/);
    });
  }

  it("the main chat reads as a conversation: a task's result is one event line, not something the requester said, and tags do not show; tasks handed out can be opened", async () => {
    Object.assign(lab.scripts, {
      'front-plan': [
        { tool: 'mcp__team__start_task', input: { title: '修复翻页', note: '起点多加了 1' } },
        { text: '马上去修。' },
      ],
      plan: [{ text: '**修好了**' }],
      'front-ended': [{ text: '翻页已经修好。' }],
    });
    const { dataDir, b } = start('claude-code');
    b.send('/chat');
    b.send('SCRIPT:plan');
    await b.waitFor(/翻页已经修好/, 40_000);
    await until(() => rows(dataDir, "SELECT 1 FROM turns WHERE status <> 'done'").length === 0, 20_000, 'all ended');
    const web = await open(dataDir);
    const [main, task] = ['ended:%', 'task:%'].map(
      (kind) =>
        rows(
          dataDir,
          `SELECT p.session_key AS k FROM turns t JOIN topics p ON p.thread_key = t.thread_key WHERE t.message_id LIKE '${kind}'`,
        )[0]?.k,
    );
    const page = (await web.open(`sessions/${main}`)).body;
    assert.match(
      text(page),
      /alice .*SCRIPT:plan 智能体 .*派发任务 修复翻页 .*马上去修。 修复翻页 已完成 .*任务“ ?修复翻页 ?”返回结果 .*智能体 .*任务的结果 .*修好了 .*翻页已经修好。/,
    );
    assert.equal(page.match(/<header><b>alice<\/b>/g)?.length, 1, 'the requester said only one thing');
    // Tags in the examples of the system prompt are original text and do not count.
    assert.doesNotMatch(page.replace(/<pre>[\s\S]*?<\/pre>/g, ''), /&lt;\/?(tasks|task_update|message)/);
    assert.ok(page.includes(`<a href="sessions/${task}">`));
    const work = (await web.open(`sessions/${task}`)).body;
    assert.match(text(work), /修复翻页 .*从主聊天派发 SCRIPT:plan .*主聊天智能体的补充说明 .*起点多加了 1 .*修好了/);
    assert.ok(work.includes(`<a href="sessions/${main}">从主聊天派发</a>`));
  });

  it("a turn started by another task's message is one event line, not something the requester said; the message says which task it came from (INV-14)", async () => {
    const start_task = (title: string) => [{ tool: 'mcp__team__start_task', input: { title } }, { text: '好。' }];
    Object.assign(lab.scripts, {
      'front-one': start_task('改接口'),
      one: [{ text: '接口改好了' }],
      'front-two': start_task('做导出'),
      two: [{ tool: 'mcp__team__message_task', input: { task: 1, message: '导出要用旧参数' } }, { text: '导出做好了' }],
    });
    const { dataDir, b } = start('claude-code');
    b.send('/chat');
    b.send('SCRIPT:one');
    await b.waitFor(/✓ 改接口 · 已完成/u, 40_000);
    b.send('SCRIPT:two');
    const peer = "SELECT 1 FROM turns WHERE message_id LIKE 'peer:%' AND status = 'done'";
    await until(() => rows(dataDir, peer).length === 1, 40_000, 'a turn for the message');
    const web = await open(dataDir);
    const key = rows(
      dataDir,
      'SELECT p.session_key AS k FROM tasks t JOIN topics p ON p.thread_key = t.thread_key ORDER BY t.id',
    );
    const page = (await web.open(`sessions/${key[0]?.k}`)).body;
    assert.match(
      text(page),
      /SCRIPT:one .*接口改好了 .*收到其他任务的消息，继续执行 .*其他任务的消息，来自 做导出 .*导出要用旧参数/,
    );
    assert.equal(page.match(/<header><b>alice<\/b>/g)?.length, 1, 'the requester said only one thing');
    assert.match(text((await web.open(`sessions/${key[1]?.k}`)).body), /给其他任务发消息 .*导出要用旧参数/);
  });

  it('an addition during the task sits in the middle of the progress, with who said it', async () => {
    // The addition arrives together with the result of step 1, and the mock model then follows the script in it.
    const both = { text: '两件都做完了' };
    lab.scripts.busy = [{ tool: 'Bash', input: { command: 'sleep 6.7171', description: '第一步' } }, both];
    lab.scripts.more = [both, both];
    const { dataDir, b } = start('claude-code');
    b.send('SCRIPT:busy');
    await until(() => processesWith('sleep 6.7171').length > 0, 60_000, 'step 1 is running');
    b.send('SCRIPT:more 顺便看看日志');
    await b.waitFor(/两件都做完了/, 60_000);
    await until(() => rows(dataDir, "SELECT 1 FROM turns WHERE status = 'joined'").length === 1, 20_000, 'merged in');
    const web = await open(dataDir);
    const page = text((await web.open(`sessions/${keyOf(dataDir)}`)).body);
    assert.match(page, /SCRIPT:busy 智能体 .*第一步 .*alice .*SCRIPT:more 顺便看看日志 .*两件都做完了/);
    assert.doesNotMatch(page, /在任务进行中补充了一句/);
  });

  it('what a subagent did follows the step that started it; an unreadable line in the record does not hide the rest; it opens even when the file is gone', async () => {
    const { dataDir, b } = start('claude-code');
    await turn(b, 'SCRIPT:split 一起查');
    await stop(b);
    const web = await open(dataDir);
    const url = `sessions/${keyOf(dataDir)}`;
    const file = transcript(dataDir, 'projects');
    appendFileSync(file, 'null\n[1]\n{"type":"user","message":7}\n{"type":"assistant","message":{"content":[{"typ');
    assert.match(
      text((await web.open(url)).body),
      /Agent 分头查 .*子智能体的记录 .*Bash 里面 .*in-55 .*里面查完了.*汇总好了/,
    );
    rmSync(file);
    assert.match(text((await web.open(url)).body), /一起查.*汇总好了.*没有找到这个任务的过程记录/);
    assert.equal((await web.open('sessions/nope')).status, 404);
  });
});
