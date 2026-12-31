// Acceptance (D-95): direct bots can use members' computers too. The agent stays on the service's machine with its own
// sign-in and works on the computer over the connection.
// Claude Code and Pi run the same cases:
// - commands run on the member's computer in their environment; files go both ways; nested parameters and screenshots
//   of desktop tools arrive intact; nothing is lost on the server side;
// - the computer is not touched before its owner confirms (INV-18), and the agent's sign-in and key never reach it;
// - no processes are left on it after stopping or disconnecting (INV-09); the agent learns of a disconnect and can go
//   on after reconnecting.
// Details of pairing and connecting are in computers.test.ts. The model is a mock; the computer is a real connection
// program in another home directory on this machine.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, until } from '../support/brain.ts';
import { FakeComputer } from '../support/computer.ts';
import { Lab, setupAccess } from '../support/lab.ts';
import type { Step } from '../support/mock-model.ts';
import { testPort } from '../support/ports.ts';

const DRIVER = fileURLToPath(new URL('../support/stub-driver.mjs', import.meta.url));
const KEY = `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab();
/** Larger than one transfer chunk, and not a multiple of it. */
const BIG = randomBytes(5_000_001);

for (const [n, agent] of (['claude-code', 'pi'] as const).entries()) {
  describe(`direct ${agent} uses a member's computer`, { timeout: 300_000 }, () => {
    const own = (name: string) => (agent === 'pi' ? name : `mcp__team__${name}`);
    const local = (command: string): Step => ({
      tool: agent === 'pi' ? 'bash' : 'Bash',
      input: agent === 'pi' ? { command } : { command, description: 'x' },
    });
    const run = (command: string, more = {}): Step => ({
      tool: own('computer_run'),
      input: { command, description: '整理文件', ...more },
    });
    const copy = (direction: string, server: string, computer: string): Step => ({
      tool: own('computer_copy'),
      input: { direction, server_path: server, computer_path: computer },
    });
    const screen = (view: number): Step => ({
      tool: own('screen_computer'),
      input: { view, actions: [{ click: { point: [3, 4] } }] },
    });
    let b: BrainProcess;
    let pc: FakeComputer;
    let home = '';
    let files = '';
    let name = '';
    /** A script's name can only have letters and digits. */
    const script = (s: string) => `${Buffer.from(s).toString('hex')}-${agent}`;

    /** Hands out a task and confirms using the computer; returns where to start reading the output. */
    async function start(what: string, steps: Step[], confirm = true): Promise<number> {
      lab.scripts[`front-${script(what)}`] = [
        { tool: own('start_task'), input: { title: what, computer: name } },
        { text: '开始' },
      ];
      lab.scripts[script(what)] = steps;
      const at = b.output.length;
      b.send(`SCRIPT:${script(what)}`);
      const asked = await b.waitFor(new RegExp(`卡片 use:computer:\\w+: 任务“${what}”`, 'u'), 30_000, at);
      if (confirm) b.send(`/click ${/use:computer:\w+/.exec(asked)?.[0]} yes`);
      return at;
    }
    const done = (what: string, at: number) => b.waitFor(new RegExp(`机器人: ✓ ${what} · 已完成`, 'u'), 90_000, at);
    /** The result of every tool step, from start to end. */
    const results = (what: string) =>
      lab.mock.requests.flatMap((r) => (r.script === script(what) && r.lastToolResult ? [r.lastToolResult] : []));
    const last = (what: string) => lab.mock.requests.findLast((r) => r.script === script(what))?.raw ?? '';

    before(async () => {
      if (!n) await lab.start();
      home = lab.dir('home-');
      files = lab.dir('files-');
      mkdirSync(join(home, '.pi/agent'), { recursive: true });
      const provider = {
        ...{ baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: KEY },
        models: [{ id: 'm', input: ['text', 'image'] }],
      };
      writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine: provider } }));
      const defaults = { defaultProvider: 'mine', defaultModel: 'm' };
      writeFileSync(join(home, '.pi/agent/settings.json'), JSON.stringify(defaults));
      const dataDir = lab.dir('dc-');
      const computers = { listen: '127.0.0.1', port: testPort() };
      configure(dataDir, { modelUrl: '', agent, direct: {}, computers });
      setupAccess(dataDir, [], ['admin add terminal:alice']);
      const env = {
        ...{ HOME: home, PATH: agentPath(lab), TH_GRACE_MS: '3000' },
        ...{ ANTHROPIC_BASE_URL: lab.modelUrl, ANTHROPIC_API_KEY: KEY },
      };
      const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
      b = lab.adopt(BrainProcess.launch(process.execPath, args, env));
      pc = new FakeComputer({ driver: DRIVER, env: { MINE: 'from-owner', SHELL: '/bin/bash' } });
    });
    after(async () => {
      pc?.dispose();
      await (n ? lab.close() : lab.killBrains());
    });

    it('pairing works as in the sandbox', async () => {
      lab.scripts[`front-${script('connect')}`] = [
        { tool: own('manage_computer'), input: { action: 'connect' } },
        { text: '好' },
      ];
      b.send('/say 大家好');
      b.send('/private');
      b.send(`SCRIPT:${script('connect')}`);
      const card = /卡片 computer:invite:[\s\S]*?```sh\n(.+)\n```/u;
      await until(() => card.test(b.output), 30_000, 'received the command to run');
      await pc.pair(card.exec(b.output)?.[1] as string);
      b.send(`/click ${/computer:pair:\w+/.exec(await b.waitFor(/卡片 computer:pair:\w+: 核对数字：/u))?.[0]} yes`);
      name = (await b.waitFor(/卡片 computer:pair:\w+: 已配对：/u)).split('已配对：')[1] as string;
      await until(() => /已连接/.test(pc.said), 20_000, `the computer shows connected: ${pc.said}`);
    });

    it('INV-18: touches the computer only after its owner confirms; commands, files and the desktop are on their computer, and the server still works as usual', async () => {
      writeFileSync(join(files, '发过去.bin'), BIG);
      mkdirSync(join(files, '只读'), { mode: 0o555 });
      const steps = [
        run('cd ~; pwd; echo $MINE; env | grep -c thsecret; true'),
        local('echo HOME=$HOME; which th'),
        copy('send', join(files, '发过去.bin'), '~/收到/大文件.bin'),
        copy('fetch', join(files, '取回来/大文件.bin'), '~/收到/大文件.bin'),
        run('echo 坏了 >&2; exit 3', { cwd: '~/收到' }),
        copy('fetch', join(files, 'x'), '~/没有这个'),
        copy('fetch', join(files, '只读/x'), '~/收到/大文件.bin'),
        screen(1),
        screen(404),
        { text: '都做完了' },
      ];
      const at = await start('整理', steps, false);
      await new Promise((r) => setTimeout(r, 1000));
      assert.deepEqual(results('整理'), [], 'nothing started before the confirmation');
      assert.deepEqual(pc.alive('hands'), []);
      b.send(`/click ${/use:computer:\w+/.exec(b.output.slice(at))?.[0]} yes`);
      await done('整理', at);

      const [ran, here, sent, got, bad, missing, denied, seen, stale] = results('整理');
      assert.equal(ran, `Finished with exit code 0.\nOutput:\n${pc.home}\nfrom-owner\n0\n`);
      assert.match(here ?? '', new RegExp(`HOME=${home}\n.*/th`), 'its own tools are still on the server');
      assert.match(sent ?? '', /Copied 5000001 bytes/);
      assert.match(got ?? '', /Copied 5000001 bytes/);
      assert.ok(readFileSync(join(pc.home, '收到/大文件.bin')).equals(BIG));
      assert.ok(readFileSync(join(files, '取回来/大文件.bin')).equals(BIG));
      assert.equal(bad, 'Finished with exit code 3.\nOutput:\n坏了\n');
      assert.match(missing ?? '', /未成功：ENOENT/);
      assert.ok(
        !existsSync(join(files, 'x')) && !existsSync(join(files, 'x.th-part')),
        'a failed fetch leaves no half file',
      );
      assert.match(denied ?? '', /EACCES/, 'a failed write fails only that step, and the service goes on');
      assert.match(seen ?? '', /屏幕收到 computer \{"view":1,"actions":\[\{"click":\{"point":\[3,4\]\}\}\]\}/);
      assert.match(last('整理'), /"media_type":"image\/png"/, 'the screenshot goes straight to the model');
      assert.match(stale ?? '', /视图已失效/);

      assert.match(last('整理'), /STUB-SCREEN/);
      assert.doesNotMatch(last('整理'), /STUB-RECORDING/);
      assert.match(last('整理'), /This task can operate the requester's own computer/);
      assert.match(last('整理'), /create_project/, "the team's abilities are still there");
      const front = lab.mock.requests.findLast((r) => r.script === `front-${script('整理')}`)?.raw ?? '';
      assert.match(front, /set can still use the repositories and connected systems on the server/);
      const leaked = spawnSync('grep', ['-rl', KEY, pc.home], { encoding: 'utf8' }).stdout;
      assert.equal(leaked, '', "the agent's key does not reach the computer");
      await until(
        () => !pc.alive('hands').length,
        10_000,
        'the task ends, and the program working over there exits too',
      );
    });

    it('a command still running can be checked again and stopped on its own; for very long output it gets only the tail, with the full text left on the computer', async () => {
      const more = (id: number, o = {}): Step => ({ tool: own('computer_output'), input: { id, ...o } });
      const at = await start('慢的', [
        run('echo 先说一句; sleep 2; echo 再说一句', { wait_seconds: 1 }),
        more(1),
        run('sleep 76.543', { wait_seconds: 0 }),
        more(2, { stop: 'yes' }),
        run('seq 1 20000'),
        more(9),
        { text: '好了' },
      ]);
      await done('慢的', at);
      const [first, rest, , stopped, long, none] = results('慢的');
      assert.equal(first, 'Still running, id 1. Use computer_output to follow it.\nOutput so far:\n先说一句\n');
      assert.equal(rest, 'Finished with exit code 0.\nOutput:\n再说一句\n');
      assert.match(stopped ?? '', /Finished with exit code SIGKILL/);
      assert.match(
        long ?? '',
        /The output is too long, so only the end is shown\. The full text is in .+\/logs\/3\.log/,
      );
      assert.match(long ?? '', /\n20000\n$/);
      assert.match(none ?? '', /没有编号为 9 的命令/);
    });

    it('INV-09: Stop also stops the processes on the computer, detached ones too', async () => {
      const at = await start('长任务', [run('setsid sleep 78.586 & sleep 78.585'), { text: '不该到这里' }]);
      await until(() => pc.alive('78.58').length >= 2, 60_000, 'started running on the computer');
      const stop = await b.waitFor(/\/task\d+\] 机器人: 停止：\/click \S+ stop/u, 10_000, at);
      b.send(stop.slice(stop.indexOf('/click')));
      await until(
        () => !pc.alive('78.58').length && !pc.alive('hands').length,
        10_000,
        'the process on the computer stopped',
      );
      await b.waitFor(/长任务 · 已停止/u, 20_000, at);
    });

    it('INV-09: when the computer disconnects halfway, everything there stops and the agent knows it was not finished; it goes on after reconnecting', async () => {
      const at = await start('断开', [
        run('sleep 79.595', { wait_seconds: 50 }),
        local('sleep 5'),
        run('echo 又能用了'),
        { text: '好了' },
      ]);
      await until(() => pc.alive('79.595').length > 0, 60_000, 'started running on the computer');
      pc.close();
      await pc.ended();
      await until(() => !pc.alive('79.595').length, 10_000, 'the process on the computer stopped');
      pc.open();
      await done('断开', at);
      const [broken, , again] = results('断开');
      assert.match(broken ?? '', /未成功：电脑已断开连接，或者电脑上的程序已退出，这一步可能没有完成/);
      assert.match(again ?? '', /又能用了/);
    });
  });
}
