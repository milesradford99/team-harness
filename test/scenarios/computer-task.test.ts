// Acceptance (D-85): the real Claude Code works on a member's computer: pairing in a private chat, handing out a task,
// confirming, and the result and files coming back to the chat.
// - INV-18: the computer is not touched without its owner's confirmation, and nobody else can use it; in groups and
//   topics it works the same (D-134);
// - INV-01, INV-07: the model key never reaches the computer, and model requests are recorded under this turn and its
//   requester;
// - INV-09: Stop also stops the processes on the computer.
// Details of ports, pairing and disconnects are in computers.test.ts. The model is a mock; the computer is a real
// connection program in another home directory on this machine.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { claudeProgram } from '../support/agents.ts';
import { type BrainProcess, until } from '../support/brain.ts';
import { FakeComputer } from '../support/computer.ts';
import { Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { testPort } from '../support/ports.ts';

const KEY = `thsecret_${randomBytes(16).toString('hex')}`;
const PORT = testPort();
/** The proxy of this machine, as the virtual machine on a Mac or Windows always has one. It refuses everything. */
const proxy = createServer((_, res) => res.writeHead(403).end());
const team = (name: string) => `mcp__team__${name}`;
const lab = new Lab();

describe("working on a member's computer", { timeout: 300_000 }, () => {
  let b: BrainProcess;
  let pc: FakeComputer;
  let dataDir = '';
  let name = '';

  /** Says something and waits for the front desk to answer. */
  const say = async (text: string) => {
    const at = b.output.length;
    b.send(text);
    await b.waitFor(/ 机器人: [✓✗■] /u, 30_000, at);
    return at;
  };
  const last = (script: string) => lab.mock.requests.findLast((r) => r.script === script);

  before(async () => {
    await lab.start();
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
    const via = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    const proxied = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: via, HTTPS_PROXY: via, NO_PROXY: 'localhost,127.0.0.1,::1' };
    const start = (title: string) => ({ tool: team('start_task'), input: { title, computer: '{{arg}}' } });
    Object.assign(lab.scripts, {
      'front-connect': [{ tool: team('manage_computer'), input: { action: 'connect' } }, { text: '{{result}}' }],
      'front-off': [{ tool: team('manage_computer'), input: { action: 'disconnect' } }, { text: '{{result}}' }],
      'front-tidy': [start('整理桌面'), { text: '开始整理。{{result}}' }],
      tidy: [
        {
          tool: 'Bash',
          input: {
            command:
              'cd ~; pwd; env | grep -c thsecret; echo $CLAUDE_CODE_AUTO_COMPACT_WINDOW; echo 归好类了 > "$OLDPWD/out/清单.txt"',
            description: 'x',
          },
        },
        { text: '电脑上看到：{{result}}' },
      ],
      ask: [{ tool: team('use_computer'), input: {} }, { text: '{{result}}' }],
      'front-long': [start('长任务'), { text: '开始' }],
      long: [{ tool: 'Bash', input: { command: 'sleep 7.8585', description: 'x' } }, { text: '不该到这里' }],
    });
    lab.mock.key = KEY;
    dataDir = lab.dir('d-');
    writeSecrets(dataDir, { model: KEY });
    setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
    b = lab.brain({
      ...{ dataDir, user: 'pm-bob', env: { TH_GRACE_MS: '4000', ...proxied } },
      settings: { computers: { listen: '127.0.0.1', port: PORT } },
    });
    pc = new FakeComputer({ claude: claudeProgram() });
    // A private chat accepts only members of an enabled group, so have them speak in the group first.
    for (const who of ['qa-amy', 'pm-bob']) for (const l of [`/as ${who}`, '/say 大家好']) b.send(l);
  });
  after(async () => {
    pc?.dispose();
    proxy.close();
    await lab.close();
  });

  it('pairing: asked for in a private chat, approved by an admin, the command run on the computer, and confirmed after checking the number', async () => {
    b.send('/private');
    await say('SCRIPT:connect');
    await b.waitFor(/\[私聊 ops-carol\] 卡片 computer:allow:terminal:pm-bob: pm-bob 申请连接自己的电脑/u);
    b.send('/click computer:allow:terminal:pm-bob yes');
    await b.waitFor(/未生效：仅管理员可以批准/u);
    b.send('/as ops-carol');
    b.send('/click computer:allow:terminal:pm-bob yes');
    b.send('/as pm-bob');
    const card = /\[私聊 pm-bob\] 卡片 computer:invite:[\s\S]*?```sh\n(.+)\n```/u;
    await until(() => card.test(b.output), 20_000, 'received the command to run');
    const number = await pc.pair(card.exec(b.output)?.[1] as string);
    const asked = await b.waitFor(/卡片 computer:pair:\w+: 核对数字：/u);
    assert.equal(asked.replace(/\D/g, '').slice(-6), number);
    b.send(`/click ${/computer:pair:\w+/.exec(asked)?.[0]} yes`);
    const paired = await b.waitFor(/卡片 computer:pair:\w+: 已配对：/u);
    name = paired.split('已配对：')[1] as string;
    await until(() => /已连接/.test(pc.said), 20_000, `the computer shows connected: ${pc.said}`);
  });

  it('INV-18: touches the computer only after its owner confirms; the result and files come back to the private chat, and the key does not reach the computer', async () => {
    const at = await say(`SCRIPT:tidy ${name}`);
    assert.match(last('front-tidy')?.raw ?? '', new RegExp(`<computer name=\\\\"${name}\\\\"[^>]* online=\\\\"yes`));
    const asked = await b.waitFor(/\[私聊 pm-bob\] 卡片 use:computer:\w+: 任务“整理桌面”需要使用电脑/u, 30_000, at);
    assert.equal(last('tidy'), undefined, 'nothing started before the confirmation');
    const card = /use:computer:\w+/.exec(asked)?.[0];
    b.send('/as ops-carol');
    b.send(`/click ${card} yes`);
    await b.waitFor(/未生效：仅 pm-bob 可以确认/u);
    b.send('/as pm-bob');
    b.send(`/click ${card} yes`);
    await b.waitFor(/\[私聊 pm-bob\] 机器人: ✓ 整理桌面 · 已完成/u, 60_000, at);
    const seen = last('tidy');
    assert.ok(
      seen?.lastToolResult?.startsWith(`${pc.home}\n0\n400000`),
      `the window goes along too: ${seen?.lastToolResult}`,
    );
    assert.equal(seen?.headers['x-api-key'], KEY);
    const leaked = spawnSync('grep', ['-rl', 'thsecret', pc.home], { encoding: 'utf8' }).stdout.split('\n');
    // The conversation record contains the text of the command above, which does not count.
    assert.deepEqual(
      leaked.filter((f) => f && readFileSync(f, 'utf8').includes(KEY)),
      [],
    );
    assert.match(seen?.raw ?? '', /You run on the requester's own computer/);
    assert.doesNotMatch(
      seen?.raw ?? '',
      /create_project/,
      "the team's projects cannot be pushed from there and are not given either",
    );
    assert.doesNotMatch(seen?.raw ?? '', /This is a private chat with one person/);
    await b.waitFor(/\[私聊 pm-bob\] \[文件 清单\.txt，\d+ 字节\]/u, 10_000, at);
    const used = rows(
      dataDir,
      "SELECT u.commander FROM model_usage u JOIN tasks k ON k.title = '整理桌面' JOIN topics t ON t.thread_key = k.thread_key AND t.session_key = u.session_key",
    );
    assert.ok(used.length >= 2 && used.every((u) => u.commander === 'terminal:pm-bob'), JSON.stringify(used));
  });

  it('going on in the same task needs no new confirmation and keeps the conversation; Stop also stops the processes on the computer', async () => {
    const topic = b.output.match(/\[私聊 pm-bob\/(task\d+)\]/gu)?.at(-1);
    b.send(`/thread ${/task\d+/.exec(topic ?? '')?.[0]}`);
    let at = b.output.length;
    b.send('接着说');
    await b.waitFor(/机器人: 收到「[\s\S]*第 2 轮对话/u, 60_000, at).catch(() => b.waitFor(/第 2 轮对话/u, 1000, at));
    assert.doesNotMatch(b.output.slice(at), /use:computer/);
    b.send('/private');
    at = await say(`SCRIPT:long ${name}`);
    const asked = await b.waitFor(/卡片 use:computer:\w+: 任务“长任务”/u, 30_000, at);
    b.send(`/click ${/use:computer:\w+/.exec(asked)?.[0]} yes`);
    await until(() => pc.alive('7.8585').length > 0, 60_000, 'started running on the computer');
    const stop = await b.waitFor(/\/task\d+\] 机器人: 停止：\/click \S+ stop/u, 10_000, at);
    b.send(stop.slice(stop.indexOf('/click')));
    await until(() => pc.alive('7.8585').length === 0, 10_000, 'the process on the computer stopped');
    await b.waitFor(/长任务 · 已停止/u, 20_000, at);
  });

  it('D-134: in a group its owner confirms in private and the result goes to the group; in a topic the conversation moves there with what was asked; nobody else can use it, and no tasks can be handed to it once disconnected', async () => {
    b.send('/chat');
    let at = await say(`SCRIPT:tidy ${name}`);
    const inGroup = last('front-tidy')?.raw ?? '';
    assert.match(inGroup, /<computers>/);
    assert.doesNotMatch(inGroup, /manage_computer/);
    const allow = async () => {
      const asked = await b.waitFor(/\[私聊 pm-bob\] 卡片 use:computer:\w+: 任务“.+”需要使用电脑/u, 30_000, at);
      b.send(`/click ${/use:computer:\w+/.exec(asked)?.[0]} yes`);
    };
    await allow();
    await b.waitFor(/\[chat\] 机器人: ✓ 整理桌面 · 已完成/u, 60_000, at);

    at = b.output.length;
    b.send('/thread 打包');
    b.send('SCRIPT:ask');
    await allow();
    await until(() => /You run on the requester's own computer/.test(last('ask')?.raw ?? ''), 60_000, 'moved there');
    await b.waitFor(/\[打包\] 机器人: ✓/u, 60_000, at);
    b.send('/as qa-amy');
    b.send('/private');
    await say(`SCRIPT:tidy ${name}`);
    assert.match(
      last('front-tidy')?.lastToolResult ?? '',
      /They have no computer named .+They have not paired one yet/,
    );
    b.send('/as pm-bob');
    b.send('/private');
    await say('SCRIPT:off');
    await pc.ended();
    await say(`SCRIPT:tidy ${name}`);
    assert.match(last('front-tidy')?.lastToolResult ?? '', /is not connected\. Ask them to open/);
  });
});
