// Acceptance: restarting the service from the admin console keeps its environment variables; only one brain runs per
// data directory; a slow start says it is starting, not that it failed (D-81).
// The service manager is fake (test/support/fake-systemd.ts), and this runs only on Linux.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, it } from 'node:test';
import type { Settings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, until } from '../support/brain.ts';
import { fakeSystemd, servicePid, stopService } from '../support/fake-systemd.ts';
import { Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { text, WebClient } from '../support/web-client.ts';

const lab = new Lab([], { inMemory: true });
const { password, ...isp } = ISP;
let line: MockLine;
let feishu: MockFeishu;
let web: WebClient | undefined;

before(async () => {
  await lab.start('openssl');
  feishu = await MockFeishu.start();
  line = new MockLine(lab.dir('l-'));
  await line.start(lab.modelUrl);
});
let units = '';
afterEach(async () => {
  await web?.stop();
  web = undefined;
  await stopService(units);
  await lab.killBrains();
  await until(() => feishu.connections === 0, 10_000, 'all disconnected');
});
after(async () => {
  feishu.close();
  await line.stop();
  await lab.close();
});

function installed(o: Partial<Settings>, keys: Record<string, string>): string {
  const dir = lab.dir('v-');
  configure(dir, { modelUrl: lab.modelUrl, feishu: { appId: APP_ID, domain: feishu.url }, ...o });
  writeSecrets(dir, { feishu: APP_SECRET, ...keys });
  setupAccess(dir, [], ['admin add feishu:on_a']);
  const db = new DatabaseSync(join(dir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec("INSERT OR REPLACE INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')");
  db.close();
  units = lab.dir('u-');
  return dir;
}

const open = async (dir: string, env: Record<string, string>) => {
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dir], env);
  return web;
};
const unitText = () => readFileSync(join(units, 'systemd/user/team-harness.service'), 'utf8');

describe('restarting the service from the admin console', { timeout: 180_000 }, () => {
  it('opening the admin console in another terminal and clicking Restart: the service keeps its key and address and says so; a slow start says it is starting', async () => {
    const dir = installed(
      {
        modelUrl: '',
        direct: { env: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'] },
        line: { proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
      } as Partial<Settings>,
      { 'line-isp': password },
    );
    const fake = fakeSystemd(units);
    const plain = {
      ...fake,
      PATH: `${join(units, 'bin')}:${agentPath(lab)}`,
      HOME: lab.dir('h-'),
      NODE_EXTRA_CA_CERTS: line.caFile,
    };
    const mine = { ANTHROPIC_API_KEY: 'mine', ANTHROPIC_BASE_URL: 'https://model.test' };
    const install = [...NODE_ARGS, CLI, 'service', 'install', '--data-dir', dir];
    const r = await BrainProcess.command(process.execPath, install, { ...plain, ...mine });
    assert.match(r.stdout, /服务已启动/);
    const w = await open(dir, plain);
    const from = servicePid(units);
    // The start checks the exit of the line first; make that slow here.
    line.slowMs = 6000;
    const restarting = w.press('restart');
    await until(() => ![undefined, from].includes(servicePid(units)), 20_000, 'a new process took over');
    await new Promise((x) => setTimeout(x, 2000));
    assert.match(text((await w.raw('status')).body), /正在启动/);
    assert.match(
      text((await restarting).body),
      /服务已重启[\s\S]*ANTHROPIC_API_KEY、ANTHROPIC_BASE_URL 沿用服务原来的值/,
    );
    line.slowMs = 0;
    assert.match(unitText(), /ANTHROPIC_API_KEY=mine/);
    assert.match(unitText(), /ANTHROPIC_BASE_URL=https:\/\/model\.test/);
    const [, troubles = '', all = ''] = text((await w.open('status')).body).split(/最近 \d+ 行中的问题|全部日志/);
    assert.match(
      troubles,
      /注意 \[后台任务\] 不可用(?!.*共 1 次)/,
      'the service marks a level in its log, by which the page picks out problems (D-117)',
    );
    assert.doesNotMatch(troubles, /已启动/);
    assert.match(all, /Team Harness 已启动/);
  });

  it('the brain is running in a terminal: the admin console does not start another, nor does a second start; there is only ever one Feishu connection', async () => {
    const dir = installed({}, { model: 'k' });
    const start = [...NODE_ARGS, CLI, 'start', '--data-dir', dir];
    lab.adopt(BrainProcess.launch(process.execPath, start));
    await until(() => feishu.connections === 1, 30_000, 'the one in the terminal connects');
    const w = await open(dir, fakeSystemd(units));
    await w.open('status');
    assert.match(text((await w.press('restart')).body), /服务正在终端中运行，未做更改/);
    assert.equal(servicePid(units), undefined);
    const second = await BrainProcess.command(process.execPath, start, { TH_CLAIM_MS: '1000' });
    assert.equal(second.status, 2);
    assert.match(second.stderr, /已有一个 Team Harness 进程在运行/);
    assert.equal(feishu.connections, 1);
  });
});
