// Acceptance (D-87): the service keeps projects that have no remote repository. Claude Code, Pi, the sandbox and the
// gateway are real; the model and the code platform are mocks.
// - an agent creates one and pushes, and new threads in other groups have it automatically; others need the requester's
//   approval to change it (INV-03, INV-08); rewritten history cannot be pushed;
// - other groups can neither see nor clone one created in a sensitive group (INV-04, INV-06); a used name cannot be
//   created again; without the gateway's marker nothing connects (INV-07);
// - it can be downloaded, deleted and restored in the admin console; after moving to a code platform the old address
//   still works and permissions move along;
// - the same in direct mode, whatever proxy the machine has.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, TURN_END, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import type { Step } from '../support/mock-model.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab([[/The access that was missing before has been approved/, 'edit']]);
let forge: MockForge;
let path = '';
let dataDir = '';
let web: WebClient | undefined;

const tried = (cmd: string) => `exec 2>&1; ${cmd}; echo 完`;
/** Registers it, clones with the command it gives, writes something and pushes. */
const make = (tool: string, shell: string, name: string, arg = 'command'): Step[] => [
  { tool, input: { name, about: `${name} 的用途` } },
  {
    tool: shell,
    input: {
      [arg]: tried(
        `git clone -q team-harness://${name} projects/${name} && cd projects/${name} && echo 1 > a && git add . && git commit -qm 一 && git push -q -u origin HEAD && git status -sb`,
      ),
      ...(shell === 'Bash' ? { description: 'x' } : {}),
    },
  },
  { text: '建好了<<{{result}}>>' },
];
const claims = (name: string): Step[] => [
  { tool: 'mcp__team__create_project', input: { name, about: '用途' } },
  { text: '工具说：{{result}}' },
];
const commit = (file: string, what: string) =>
  `echo ${what} > ${file} && git add . && git commit -q --allow-empty -m ${what}`;
const start = (agent: 'claude-code' | 'pi' = 'claude-code') =>
  lab.brain({ dataDir, user: 'pm-bob', settings: { agent }, env: { ...lab.trust(forge), PATH: path } });
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
/** Says something as someone in a thread of a group. */
function say(b: BrainProcess, at: string, who: string, script: string): Promise<string> {
  const [group, thread] = at.split('/');
  for (const l of [`/group ${group}`, `/thread ${thread}`, `/as ${who}`]) b.send(l);
  return turn(b, `SCRIPT:${script} 做一下`);
}
const sent = (script: string) => lab.mock.requests.find((r) => r.script === script)?.raw ?? '';
const pushes = (verdict: string) =>
  rows(dataDir, `SELECT * FROM egress_log WHERE verdict = '${verdict}' AND action = 'write local/recon-tool'`);

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  path = agentPath(lab);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  forge.addRepo('acme/recon', undefined, { empty: true });
  forge.addRepo('acme/salary');
  dataDir = lab.dir('lp-');
  writeSecrets(dataDir, { gh: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: ['acme/order-service', 'acme/recon'], sensitive: ['acme/salary'] })],
    [
      'admin add terminal:ops-carol',
      ...['main', 'other', 'pay'].map((g) => `open terminal:${g}`),
      'grant terminal:pay read github/acme/salary',
    ],
  );
  const inside = 'th-repo open recon-tool 2>/dev/null; cd projects/recon-tool';
  Object.assign(lab.scripts, {
    make: make('mcp__team__create_project', 'Bash', 'recon-tool'),
    secret: make('mcp__team__create_project', 'Bash', 'pay-calc'),
    'make-pi': make('create_project', 'bash', 'pi-tool'),
    again: claims('recon-tool'),
    platform: claims('order-service'),
    bad: claims('../x'),
    edit: bash(
      tried(`cat projects/README.md; ${inside} && ls && ${commit('b', '二')} && git push -q; git log --format=%an:%s`),
      '看到<<{{result}}>>网关：{{denials}}',
    ),
    stale: bash(
      tried(
        `${inside} && ${commit('c', '三')}; git push -q | grep -o 'fetch first'; git pull -q --rebase && git push -q && git log --format=%s`,
      ),
    ),
    force: bash(
      tried(`${inside} && git reset -q --hard HEAD~1 && git push -q --force; git reset -q --hard origin/main`),
    ),
    peek: bash(
      tried(
        'cat projects/README.md; git clone -q team-harness://pay-calc x; git clone -q team-harness://no-such y; u=$(git ls-remote --get-url team-harness://recon-tool); for p in HEAD objects/info/packs "info/refs?service=git-upload-pack&x=1" git-upload-archive; do curl -s -o /dev/null -w "%{http_code} " -H "x-th-git: guess" "$u/$p"; done',
      ),
    ),
    late: bash(tried(`${inside} && ${commit('d', '四')} && git push -q; git status -sb`)),
    moved: bash(tried(`${inside} && ${commit('e', '五')} && git push -q; git status -sb`)),
    clone: bash(tried('git clone -q team-harness://recon-tool again && ls again | xargs')),
  });
});
after(async () => {
  await web?.stop();
  await lab.close(forge);
});

describe('the service keeps projects without a remote', { timeout: 600_000 }, () => {
  it("creating needs no approval, and new threads in other groups have it automatically; others' changes need the requester's approval, a later push merges first, and rewritten history cannot be pushed", async () => {
    const b = start();
    const made = await say(b, 'main/t1', 'pm-bob', 'make');
    assert.match(made, /## main\.\.\.origin\/main\n/, 'it was pushed');
    assert.match(made, /已新建项目 recon-tool，所有已启用的群组可读，由 pm-bob 负责/);

    const at = b.output.length;
    const denied = await say(b, 'other/t2', 'dev-dan', 'edit');
    const { system } = JSON.parse(sent('edit'));
    assert.match(JSON.stringify(system), /projects\/README\.md/);
    assert.doesNotMatch(JSON.stringify(system), /recon-tool|order-service/, 'the prompt only says where the list is');
    assert.match(
      denied,
      /- projects\/recon-tool\/: local project team-harness:\/\/recon-tool, recon-tool 的用途\n(- .*\n)+a\n/,
    );
    assert.match(denied, /dev-dan 没有 local\/recon-tool 的写入权限/);
    await b.waitFor(/私聊 pm-bob[\s\S]*卡片 [A-Z2-9]{6}: .* 申请写入 recon-tool/, 30_000, at);
    const card = b.output.slice(at);
    const id = /卡片 ([A-Z2-9]{6}): .* 申请写入 recon-tool/.exec(card)?.[1];
    assert.match(card, /git push 到 本机项目 recon-tool/);
    b.send('/as pm-bob');
    const from = b.output.length;
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, from);
    assert.equal(pushes('deny').length, 1);
    assert.deepEqual(
      new Set(pushes('allow').map((r) => r.commander)),
      new Set(['terminal:pm-bob', 'terminal:dev-dan']),
    );

    assert.match(await say(b, 'main/t1', 'pm-bob', 'stale'), /fetch first[\s\S]*\n三\n二\n(二\n)?一\n/);
    assert.match(await say(b, 'main/t1', 'pm-bob', 'force'), /non-fast-forward|denying/);
    await stop(b);
  });

  it("INV-04, INV-06, INV-07: other groups cannot see one created in a sensitive group, a used name cannot be created again, the marker cannot be forged, and only git's few addresses are accepted", async () => {
    const b = start();
    assert.match(await say(b, 'pay/t1', 'pm-bob', 'secret'), /已新建项目 pay-calc，仅本群组可读/);
    // The notice to admins is sent separately and may arrive late on a busy machine, mixed into the next output.
    await b.waitFor(/pm-bob 是 pay-calc 的负责人/);
    const seen = await say(b, 'main/t3', 'dev-dan', 'peek');
    assert.match(seen, /order-service/);
    assert.doesNotMatch(seen.split('OUT<<')[1]?.split('Cloning')[0]?.split('fatal')[0] ?? '', /pay-calc/);
    assert.match(seen, /pay-calc\/'?: The requested URL returned error: 403/);
    assert.match(
      seen,
      /no-such\/'?: The requested URL returned error: 403/,
      'says the same whether the project exists or not',
    );
    assert.match(seen, /403 403 403 403 完/);
    assert.doesNotMatch(sent('peek'), /pay-calc 的用途/);
    for (const [script, said] of [
      ['again', /The name recon-tool is taken/],
      ['platform', /The name order-service is taken/],
      ['bad', /名称只能包含小写字母、数字和连字符/],
    ] as const) {
      assert.match(await say(b, `other/${script}`, 'dev-dan', script), said);
    }
    const owners = rows(
      dataDir,
      "SELECT subject, object FROM relations WHERE relation = 'owner' AND object LIKE 'res:%'",
    );
    assert.deepEqual(owners.map((r) => `${r.subject} ${r.object}`).sort(), [
      'user:terminal:pm-bob res:local/pay-calc',
      'user:terminal:pm-bob res:local/recon-tool',
    ]);
    const host = String(rows(dataDir, "SELECT host FROM egress_log WHERE action LIKE '%local/%'").at(-1)?.host);
    const url = `http://${host.replace('0.0.0.0', '127.0.0.1')}/recon-tool/info/refs?service=git-upload-pack`;
    assert.equal((await fetch(url)).status, 403, 'another process on this machine connects directly');
    await stop(b);
  });

  it('Pi can create one too; after a service restart with another port, old threads can still push', async () => {
    const b = start('pi');
    assert.match(await say(b, 'main/pi', 'pm-bob', 'make-pi'), /## main\.\.\.origin\/main\n/);
    await stop(b);
    const c = start();
    assert.match(await say(c, 'main/t1', 'pm-bob', 'late'), /## main\.\.\.origin\/main\n/);
    await stop(c);
  });

  it('admin console: download, delete, restore; after moving to a code platform the old address still works and permissions move along', async () => {
    const b = start();
    web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], lab.trust(forge));
    const list = text((await web.open('repos')).body);
    assert.match(list, /recon-tool recon-tool 的用途 pm-bob .*? 业务 [\d.]+ KB 下载代码/);
    assert.match(list, /pay-calc .*? 敏感/);
    const zip = await web.raw('file/project?name=recon-tool');
    assert.equal(zip.status, 200);
    assert.match(zip.body, /^PK[\s\S]*recon-tool\/a/);
    assert.equal((await web.raw('file/project?name=../brain')).status, 404);

    await web.open('repos/local%2Frecon-tool');
    assert.match(text((await web.press('project-delete', { name: 'recon-tool' })).body), /30 天内可恢复/);
    assert.match(await say(b, 'main/t4', 'pm-bob', 'clone'), /403/);
    await web.press('project-restore', { name: 'recon-tool' });
    assert.match(await say(b, 'main/t4', 'pm-bob', 'clone'), /OUT<<a b c d/);

    await web.open('repos/local%2Fpay-calc');
    const no = await web.press('project-move', { name: 'pay-calc', to: 'github/acme/recon' });
    assert.match(text(no.body), /该项目是敏感项目，目标是业务仓库/);
    await web.open('repos/local%2Frecon-tool');
    const full = await web.press('project-move', { name: 'recon-tool', to: 'github/acme/order-service' });
    assert.match(text(full.body), /已有内容，请选择空仓库/);
    const moved = await web.press('project-move', { name: 'recon-tool', to: 'github/acme/recon' });
    assert.match(text(moved.body), /已将项目 recon-tool 搬到 github\/acme\/recon/);
    await web.stop();
    web = undefined;
    assert.match(
      await say(b, 'main/t1', 'pm-bob', 'moved'),
      /## main\.\.\.origin\/main\n/,
      'the old address, and the permissions moved',
    );
    assert.match(forge.git('acme/recon', ['log', '--format=%s', 'main']), /^五\n四\n三\n[\s\S]*一$/);
    await stop(b);
  });
});

describe('direct mode', { timeout: 300_000 }, () => {
  it('creating, pushing and having it in other threads all work, and rewritten history is refused too; a proxy on the machine does not matter', async () => {
    const dir = lab.dir('dl-');
    configure(dir, { modelUrl: '', direct: {} });
    setupAccess(dir, [], ['admin add terminal:pm-bob']);
    const env = {
      ...{ HOME: lab.dir('home-'), PATH: path, ANTHROPIC_BASE_URL: lab.modelUrl, ANTHROPIC_API_KEY: 'mine' },
      ...{ http_proxy: 'http://127.0.0.1:9', no_proxy: new URL(lab.modelUrl).host },
      ...{ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: '本机' },
      ...{ GIT_AUTHOR_EMAIL: 'a@example.invalid', GIT_COMMITTER_EMAIL: 'a@example.invalid' },
    };
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dir, '--as', 'pm-bob'];
    const b = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    assert.match(await say(b, 'main/t1', 'pm-bob', 'make'), /## main\.\.\.origin\/main\n/);
    assert.match(await say(b, 'other/t2', 'pm-bob', 'edit'), /本机:二\n本机:一/);
    assert.match(await say(b, 'other/t2', 'pm-bob', 'force'), /non-fast-forward|denying/);
    await stop(b);
  });
});
