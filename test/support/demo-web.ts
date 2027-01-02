// Web demo without real data and without installing a service: Feishu, the model and the code platform are mocked on
// this machine, and everything is deleted on exit.
//   npm run demo:web            an admin console used for over a month, with demo data
//   npm run demo:web -- --new   the setup wizard from the beginning; the terminal shows what to enter at each step
import './demo-language.ts';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { catalog } from '../../scripts/prompts.ts';
import { appliedLog, fingerprint, openState, type Runner, startPulse, startWeb } from '../../src/brain/index.ts';
import {
  createHarnessRepo,
  everyBot,
  LOCAL,
  openBrowser,
  Projects,
  readSettings,
  seedHarness,
  writeSettings,
} from '../../src/config/index.ts';
import { Grants } from '../../src/policy/index.ts';
import { CLI, NODE_ARGS, skipDefaultSetup } from './brain.ts';
import { DemoJobs } from './demo-background.ts';
import { actionTicket, demoPending } from './demo-pending.ts';
import { demoProblems } from './demo-problems.ts';
import { GROUPS, PEOPLE, PRICES, SQL_TURN, seed } from './demo-seed.ts';
import { demoVersions } from './demo-versions.ts';
import { say } from './demo-words.ts';
import { fakeSystemd } from './fake-systemd.ts';
import { APP_ID, APP_SECRET, MockFeishu } from './mock-feishu.ts';
import { MockModel } from './mock-model.ts';

const fresh = process.argv.includes('--new');
const dataDir = mkdtempSync(join(homedir(), '.th-demo-web-'));
const feishu = await MockFeishu.start();
const model = new MockModel({}, []);
model.key = `demo-${randomBytes(6).toString('hex')}`;
model.lists = { '/v1/models': [{ id: 'demo-model' }, { id: 'demo-mini' }] };
const modelUrl = await model.start();
process.env.TH_TEST_FEISHU = feishu.url;
const here = new URL('./feishu-here.mjs', import.meta.url).href;
await import(here);
const state = openState(dataDir);

/** Runs as a child process and leaves the real service on this machine alone. */
let brain: ReturnType<typeof spawn> | undefined;
const runner: Runner = {
  start() {
    brain?.kill();
    const args = [...NODE_ARGS, '--import', here, CLI, 'start', '--data-dir', dataDir];
    brain = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'] });
    return [];
  },
  stop: () => brain?.kill() ?? false,
  installed: () => true,
};

if (fresh) {
  // Installing creates a Harness repository, which must not really download the shared environment.
  skipDefaultSetup(dataDir);
  // Leaves a few seconds to read what the Feishu step says.
  setTimeout(() => {
    feishu.admin.confirmedBy = 'ou_p0';
  }, 15_000).unref();
} else {
  for (const [id, name] of GROUPS) {
    feishu.names.set(id as string, name as string);
    feishu.members.set(id as string, PEOPLE);
  }
  feishu.external.add('oc_g3');
  // The Harness repository's content is what a new one has, taken from this machine; the address on the page is fake.
  const harness = join(dataDir, 'team-harness');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', harness]);
  const at = { dataDir, url: harness, token: () => undefined };
  await seedHarness(at, { channel: 'cli', id: 'demo', name: say`周明` });
  await createHarnessRepo(at).refresh();
  const talk = { appId: APP_ID, domain: feishu.url };
  writeSettings(dataDir, {
    channel: 'feishu',
    feishu: talk,
    accounts: { model: { type: 'key', name: 'Anthropic', url: modelUrl, auth: 'x-api-key' } },
    model: { account: 'model', name: 'demo-model' },
    bots: [
      {
        name: say`代码助手`,
        feishu: { appId: 'cli_00000000000000b2', domain: feishu.url },
        ...{ agent: 'claude-code', model: { account: 'model', name: 'demo-model' } },
      },
    ],
    harness: 'https://github.com/acme/team-harness',
  });
  state.secrets.set({ name: 'feishu' }, APP_SECRET);
  state.secrets.set({ name: 'model' }, model.key);
  const soon = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toLocaleDateString('sv-SE');
  state.secrets.set({ name: 'github', owner: say`周明`, expires: soon }, 'demo');
  state.secrets.set({ name: 'gitlab' }, 'demo');
  for (const name of ['orders-db', 'aliyun', 'aws', 'grafana', 'feishu-docs']) state.secrets.set({ name }, 'demo');
  state.db.exec(`CREATE TABLE IF NOT EXISTS setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO setup_marks VALUES ('finished', '1'), ('model-ok', '1')`);
  seed(state.db, dataDir);
  actionTicket(state.db, SQL_TURN, PEOPLE[2] as [string, string]);
  const [, [id, name]] = PEOPLE as [[string, string], [string, string]];
  const project = { name: 'recon-tool', about: say`每天核对退款和流水，把差异发到群组` };
  await new Projects(dataDir).create({ ...project, by: { channel: 'feishu', id, name } });
  const grants = new Grants(state.db, 'cli:demo');
  grants.setLevel({ system: LOCAL, name: project.name }, 'business');
  grants.grant(`feishu:${id}`, 'own', `${LOCAL}/${project.name}`);
  writeFileSync(join(dataDir, 'prices.json'), JSON.stringify(PRICES), { mode: 0o600 });
  startPulse(state.db, () => true);
  demoPending(state.db, state.secrets);
  // The log on the page must be the demo's, not that of the service really running on this machine.
  Object.assign(process.env, fakeSystemd(dataDir));
  demoProblems(state, dataDir, `feishu:${PEOPLE[0]?.[0]}`);
  // There is no real service: whatever is changed counts as applied.
  const log = appliedLog(state);
  // Trying "Uninstall and delete data" really deletes the demo data.
  const bots = () => {
    const now = readSettings(dataDir);
    return now ? everyBot(now).map((b) => b.id ?? '') : [];
  };
  const apply = () => log.write(fingerprint(state, log.salt), { busy: [], bots: bots() });
  apply();
  setInterval(apply, 200).unref();
}

// There are no real processes in the demo; stopping only changes the state here.
const jobs = fresh ? {} : { jobs: new DemoJobs(state.db, dataDir) };
const demo = demoVersions(join(dataDir, 'app'));
const web = await startWeb(state, {
  port: Number(process.env.PORT ?? 0),
  runner,
  catalog: catalog(),
  ...jobs,
  ...demo,
});
console.log(say`演示环境，全部为模拟数据：\n\n  ${web.url}\n`);
if (fresh) {
  console.log(say`配置模型时选择“其他”，填写：\n  接口地址 ${modelUrl}\n  模型名称 demo\n  API Key  ${model.key}`);
  console.log(say`飞书步骤会在几秒后自动确认，然后自动启动服务、创建群组。`);
  console.log(
    say`群组建好几秒后会模拟提交一个任务，收到回答后自动进入新手教程。演示中没有飞书客户端，教程的步骤可以跳过或点名称查看。`,
  );
  // In the real Feishu, a person sends this.
  const asking = setInterval(() => {
    const [chat] = feishu.names.keys();
    if (!chat || !feishu.connections) return;
    clearInterval(asking);
    feishu.members.set(chat, [['ou_p0', say`周明`]]);
    setTimeout(() => feishu.say({ chat, user: 'ou_p0', text: say`介绍一下你能为团队做什么`, mention: true }), 4000);
  }, 1000);
}
console.log(say`按 Ctrl-C 退出，临时数据会一并删除。`);
await openBrowser(web.ticket(), process.env);
// Clean up when the terminal closes, on Ctrl-C and on kill: wait for the brain to stop first, then delete temporary
// data.
let leaving = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, async () => {
    if (leaving) return;
    leaving = true;
    if (brain && brain.exitCode === null && brain.signalCode === null) {
      const gone = once(brain, 'exit');
      brain.kill();
      await gone;
    }
    state.db.close();
    rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  });
}
