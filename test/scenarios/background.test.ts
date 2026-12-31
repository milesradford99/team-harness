// Acceptance (D-102): a direct-mode agent starts a web service and a long command in the background, and the turn ends
// at once; after Team Harness is killed both are still there.
// The command ends while the service is away, and when the service is back it wakes the original task with the exit
// code. Claude Code, Pi and systemd are real; the model is a mock.
//
// Needs Linux and a systemd user service, and is skipped otherwise; only creates units whose names carry the temporary
// data directory's ID, and stops them afterwards.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { backgroundProblem, stopBackground } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, skipDefaultSetup, until } from '../support/brain.ts';
import { Lab, rows, setupAccess, turn } from '../support/lab.ts';
import { testPort } from '../support/ports.ts';
import { inThisNet } from '../support/same-net.ts';

const skip = (await backgroundProblem()) ?? false;
const lab = new Lab(
  [
    [/The next step you wrote down/, 'woken'],
    [/^claude-code 预览/, 'serve-claude-code'],
    [/^pi 预览/, 'serve-pi'],
    [/^claude-code 导入/, 'job-claude-code'],
    [/^pi 导入/, 'job-pi'],
  ],
  { inMemory: true },
);
const PORTS = { 'claude-code': testPort(), pi: testPort() } as const;
const dirs: string[] = [];
let env: Record<string, string> = {};

before(async () => {
  await lab.start('git', 'openssl');
  // This machine's own sign-in: Pi's is in its configuration file.
  const home = lab.dir('home-');
  mkdirSync(join(home, '.pi/agent'), { recursive: true });
  const mine = { baseUrl: lab.modelUrl, api: 'anthropic-messages', apiKey: 'mine', models: [{ id: 'm' }] };
  writeFileSync(join(home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine } }));
  const defaults = { defaultProvider: 'mine', defaultModel: 'm' };
  writeFileSync(join(home, '.pi/agent/settings.json'), JSON.stringify(defaults));
  env = { HOME: home, PATH: agentPath(lab), ANTHROPIC_BASE_URL: lab.modelUrl, ANTHROPIC_API_KEY: 'mine' };
  for (const [agent, port] of Object.entries(PORTS)) {
    const page = `require('http').createServer((q, r) => r.end('页面' + process.cwd())).listen(${port}, '127.0.0.1')`;
    const tool = agent === 'pi' ? 'run_background' : 'mcp__team__run_background';
    const said = { text: '工具说：{{result}}' };
    const serve = {
      what: 'service',
      name: '预览',
      command: inThisNet(`"${process.execPath}" -e "${page}"`),
      port,
      hours: 0,
    };
    const job = { what: 'command', name: '导入', command: 'sleep 5\necho 导入到一半\nexit 7', next: '看哪里错了' };
    lab.scripts[`serve-${agent}`] = [{ tool, input: serve }, said];
    lab.scripts[`job-${agent}`] = [{ tool, input: job }, said];
  }
  lab.scripts.woken = [{ text: '看过了，导入缺一列' }];
});
after(async () => {
  for (const d of dirs) await stopBackground(d);
  await lab.close();
});

describe('background jobs outlive the turn and a service restart', { skip, timeout: 240_000 }, () => {
  for (const agent of ['claude-code', 'pi'] as const) {
    it(agent, async () => {
      const dataDir = lab.dir('bg-');
      dirs.push(dataDir);
      configure(dataDir, { modelUrl: '', agent, direct: {} });
      setupAccess(dataDir, [], ['admin add terminal:alice']);
      skipDefaultSetup(dataDir);
      const start = () => {
        const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
        return lab.adopt(BrainProcess.launch(process.execPath, args, { ...env, TH_LOOK_MS: '300' }));
      };
      const url = `http://127.0.0.1:${PORTS[agent]}`;
      const page = async () => (await fetch(url)).text().catch(() => '');

      const a = start();
      await turn(a, `${agent} 预览`);
      await a.waitFor(new RegExp(`正在运行后台服务「预览」（${url}，仅服务器本机可访问），长期运行`));
      const key = String(rows(dataDir, 'SELECT session_key FROM topics')[0]?.session_key);
      assert.equal(await page(), `页面${dataDir}/s/${key}/ws`, "in the thread's working directory");
      a.send(`${agent} 导入`);
      await a.waitFor(/等待中：后台命令「导入」/, 60_000);
      a.kill('SIGKILL');
      await a.exited;
      const [job] = rows(dataDir, `SELECT job_json FROM waits WHERE kind = 'run'`);
      const { key: id } = JSON.parse(String(job?.job_json)) as { key: string };
      await until(
        () => existsSync(`${dataDir}/bg/${id}/result`),
        20_000,
        'left a result even without the service watching',
      );
      assert.match(await page(), /^页面/, 'the service is still on');

      const b = start();
      await b.waitFor(/看过了，导入缺一列/, 60_000);
      const raw = lab.mock.requests.at(-1)?.raw ?? '';
      assert.match(raw, /后台命令「导入」异常结束（退出码 7）/);
      assert.match(raw, /The next step you wrote down: 看哪里错了/);
      assert.match(raw, /导入到一半/);
      assert.match(await page(), /^页面/, 'recognized after the restart, not stopped');
      b.kill('SIGTERM');
      await b.exited;
      assert.match(await page(), /^页面/);
      assert.equal(await stopBackground(dataDir), 1);
      await assert.rejects(fetch(url), '移除服务前全部停掉');
    });
  }
});
