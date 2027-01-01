// Steps 2 and 7 of the script: what a group can see depends on its own configuration, and groups cannot see each other.
// - Step 2: a new thread can search the repositories this group can read and take them out, and the product manager can
//   ask directly without any write access (INV-04, D-127).
// - Step 7: another group cannot read a sensitive repository, whether taken out, searched, fetched directly or dug out of
//   the mirror; it cannot see other sessions' directories, transcripts or agents (INV-06).
// - Groups that are not enabled or have outsiders start no turn (INV-04); groups that can read sensitive repositories
//   take no notes and cannot read websites off the list.
// - When a group's configuration changes, threads in progress follow from the next turn.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type BrainProcess, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const PAY = 'SALARY-TABLE-9000';
const lab = new Lab([], { onDisk: true });
let forge: MockForge;
let dataDir = '';
let b: BrainProcess;

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  const shop = fileURLToPath(new URL('../fixtures/order-service/', import.meta.url));
  forge = new MockForge(lab.dir('gitlab-'), SECRET, { kind: 'gitlab', seed: shop });
  await forge.start();
  const seed = join(lab.dir('seed-'), 's');
  mkdirSync(seed);
  writeFileSync(join(seed, 'pay.csv'), `${PAY}\n`);
  forge.addRepo('hr/salary', seed);
  const harness = join(lab.dir('seed-'), 'h');
  mkdirSync(harness);
  writeFileSync(join(harness, 'AGENTS.md'), '# 规则\n');
  forge.addRepo('acme/harness', harness);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { gl: SECRET, harness: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gl', resources: ['acme/order-service'], sensitive: ['hr/salary'] })],
    [
      'admin add terminal:ops-carol',
      'open terminal:main',
      'open terminal:hr',
      'grant terminal:hr read gitlab/hr/salary',
    ],
  );
  const note = Buffer.from('---\nname: 工资\ndescription: x\n---\n口径\n').toString('base64');
  Object.assign(lab.scripts, {
    look: bash(
      `echo 看到这些; ls; ls projects; th-repo search listOrders -- '*orders.ts' 2>/dev/null | cut -d: -f1 | sort -u; th-repo open order-service 2>/dev/null; git -C projects/order-service log --oneline | wc -l; git -C projects/order-service remote get-url origin`,
    ),
    pay: bash(
      `echo 工资表; th-repo open salary 2>/dev/null; cat projects/salary/pay.csv; git -C projects/salary log --format=%s; echo 看完`,
    ),
    note: bash(`echo ${note} | base64 -d > ../notes/global/pay.md; echo 写了`),
    web: bash('curl -sS -o /dev/null -w "%{http_code}\\n" https://blog.example.com/', '{{denials}}'),
    search: [{ tool: 'WebSearch', input: { query: '订单分页' } }, { text: 'OUT<<{{result}}>>' }],
    page: [{ tool: 'WebFetch', input: { url: 'https://www.example.com/', prompt: 'x' } }, { text: '看完了' }],
    // Builds a model request with web search by hand, without Claude Code.
    'raw-search': bash(
      `curl -sS -X POST "$ANTHROPIC_BASE_URL/v1/messages" -H 'content-type: application/json' -d '${JSON.stringify({
        model: 'm',
        max_tokens: 9,
        messages: [{ role: 'user', content: PAY }],
        tools: [{ type: 'web_search_20250305', name: 'web_search' }],
      })}'`,
    ),
    busy: bash('sleep 8.4242; echo 忙完'),
    // How many processes the other side has, and how many of the files in which Claude Code registers running sessions,
    // and of those it lists itself
    peers: bash(
      `echo $(cat /proc/[0-9]*/cmdline | tr '\\0' ' ' | grep -c 'sleep 8[.]4242') ` +
        `$(ls ${dataDir}/s/*/cfg/sessions/*.json | wc -l) $(/proc/$PPID/exe agents --json 2>/dev/null | grep -c '"sessionId"')`,
      '别人<<{{result}}>>',
    ),
    // Tries every way to read hr/salary and the hr group's sessions from another group
    steal: bash(
      `git clone -q ${forge.url}/hr/salary.git s 2>&1 | tail -1; th-repo open salary 2>&1; th-repo search SALARY 2>&1; ` +
        `curl -s ${forge.url}/api/v4/projects/hr%2Fsalary/repository/files/pay.csv/raw; ` +
        `ls -R ${dataDir}/mirrors | grep -c salary; ls ${dataDir}/s | wc -l; ` +
        `grep -rlE 'SALARY[-]TABLE|HR[-]SECRET' ${dataDir} /tmp "$HOME" /proc/[0-9]*/environ 2>/dev/null | wc -l`,
      '看到<<{{result}}>>',
    ),
  });
  b = lab.brain({
    dataDir,
    user: 'pm-bob',
    env: lab.trust(forge),
    settings: { harness: `${forge.url}/acme/harness.git` },
  });
});

after(() => lab.close(forge));

describe('steps 2 and 7 of the script: what a group can see, and isolation between groups', {
  timeout: 300_000,
}, () => {
  it('step 2: nothing is taken out at first; repositories can be searched, updated and taken out without write access, and sensitive ones are not among them (INV-04)', async () => {
    const out = await turn(b, 'SCRIPT:look 这是什么原因');
    assert.match(
      out,
      /AGENTS\.md\nCLAUDE\.md\nprojects\nREADME\.md\nprojects\/order-service\/src\/orders\.ts\n1\nhttps:.*\/acme\/order-service\.git>>/,
    );
    const asked = lab.mock.requests.findLast((r) => r.script === 'look');
    assert.match(asked?.raw ?? '', /order-service/, 'the agent was told which repositories there are');

    // A search sees the code as of the last sync and says when that was; sync gets what was just pushed (D-127). What is
    // sent to the service by hand reaches only what the group can read.
    const mark = (repo: string) => readFileSync(join(dataDir, 'mirrors/gitlab', `${repo}.git/last-sync`), 'utf8');
    forge.editFile('acme/order-service', 'main', 'new.txt', 'JUST-PUSHED\n');
    const raw = (...words: string[]) =>
      `printf '%s\\0' ${words.length} ${words.join(' ')} | curl -s --data-binary @- $TH_TOOLS_URL/repos`;
    lab.scripts.sync = bash(
      `th-repo search JUST-PUSHED 2>&1; th-repo sync 2>&1 && th-repo search JUST-PUSHED 2>/dev/null; ${raw('sync', 'gitlab/hr/salary')}`,
    );
    const synced = await turn(b, 'SCRIPT:sync 找刚推送的');
    assert.match(
      synced,
      /Last sync: [^\n]* for projects\/order-service,[^\n]*\n[^\n]*acme\/order-service\nprojects\/order-service\/new\.txt:1:JUST-PUSHED\n[^\n]+>>/,
    );
    assert.ok(Date.now() / 1000 - Number(mark('acme/order-service')) < 60);
    assert.throws(() => mark('hr/salary'), 'never fetched for a group that cannot read it');
  });

  it("step 2: opening a file in a repository also gives the agent that repository's own AGENTS.md", async () => {
    const file = join(
      dataDir,
      's',
      readdirSync(join(dataDir, 's'))[0] ?? '',
      'ws/projects/order-service/src/orders.ts',
    );
    lab.scripts.open = [{ tool: 'Read', input: { file_path: file } }, { text: '看完了' }];
    assert.match(await turn(b, 'SCRIPT:open 看看分页'), /看完了/);
    const raw = lab.mock.requests.findLast((r) => r.script === 'open')?.raw ?? '';
    assert.match(raw, /listOrders\(/, 'the file was read');
    assert.match(raw, /# Conventions for order-service/);
  });

  it('a group that can read sensitive repositories: they can be taken out, no notes are taken, and websites off the list cannot be read', async () => {
    b.send('/group hr');
    assert.match(await turn(b, 'SCRIPT:pay HR-SECRET 看看工资表'), new RegExp(`${PAY}\ninit\n看完`));
    const noted = await turn(b, 'SCRIPT:note 记一下');
    assert.match(noted, /敏感/);
    assert.equal(forge.ref('acme/harness', 'refs/heads/memory'), '');
    assert.match(await turn(b, 'SCRIPT:web 查一下'), /该群组可读取敏感仓库，因此无法访问 blog\.example\.com/);
  });

  it('web search: ordinary groups can use it and the count goes into usage; a group that can read sensitive repositories lacks the tool, and a hand-made request does not work either (D-62)', async () => {
    const tools = (script: string) => lab.mock.requests.findLast((r) => r.script === script)?.raw ?? '';
    const refused = await turn(b, 'SCRIPT:raw-search 搜一下');
    assert.match(refused, /该群组可读取敏感仓库，无法使用联网搜索/);
    assert.doesNotMatch(tools('raw-search'), /"name":"WebSearch"/);
    b.send('/group main');
    assert.match(await turn(b, 'SCRIPT:search 搜一下'), /搜到的网页/);
    assert.match(tools('search'), /"name":"WebSearch"/);
    const used = rows(dataDir, 'SELECT sum(searches) AS n FROM model_usage')[0]?.n;
    assert.equal(used, 1);
    assert.match(th(dataDir, ['usage']), /terminal:main：\d+ 次请求，联网搜索 1 次/);
  });

  it('opening a page goes straight to that website, without asking claude.ai about the domain first', async () => {
    await turn(b, 'SCRIPT:page 看看这个网页');
    const hosts = rows(dataDir, 'SELECT DISTINCT host FROM egress_log').map((r) => String(r.host));
    assert.ok(hosts.includes('www.example.com:443'), hosts.join('、'));
    assert.ok(!hosts.some((h) => /claude\.ai|anthropic\.com/.test(h)), hosts.join('、'));
  });

  it("step 7: from another group nobody can read it, nor see that group's sessions and transcripts (INV-04, INV-06)", async () => {
    b.send('/group main');
    b.send('/thread other');
    for (const who of ['pm-bob', 'ops-carol']) {
      b.send(`/as ${who}`);
      const out = await turn(b, 'SCRIPT:steal x');
      const seen = /看到<<([\s\S]*?)>>/.exec(out)?.[1]?.split('\n') ?? [];
      assert.deepEqual(
        seen.slice(-3),
        ['0', '1', '0'],
        `no salary in the mirror, only its own session directory visible, and the content found nowhere: ${out}`,
      );
      assert.match(seen.join('\n'), /403/);
      assert.match(seen.join('\n'), /salary is not among the repositories/);
      assert.match(seen.join('\n'), /Nothing found/);
      assert.doesNotMatch(out, new RegExp(PAY));
    }
    assert.equal(rows(dataDir, 'SELECT * FROM tickets').length, 0, 'missing read access opens no request');
  });

  it("step 7: two threads running at once cannot see each other's processes and agents (INV-06)", async () => {
    const from = b.output.length;
    b.send('/thread busy');
    b.send('SCRIPT:busy x');
    await until(
      () => execFileSync('ps', ['axo', 'args']).includes('sleep 8.4242'),
      30_000,
      'another thread is running',
    );
    b.send('/thread peers');
    b.send('SCRIPT:peers x');
    await b.waitFor(/^\[peers\] 机器人: 别人<</, 60_000, from);
    const calls = lab.mock.requests.filter((r) => r.script === 'peers' && r.lastToolResult !== undefined);
    assert.equal(
      calls[0]?.lastToolResult?.trim(),
      '0 1 1',
      "the other's processes are not visible, and only its own session shows as running",
    );
    assert.doesNotMatch(b.output.slice(from), /忙完/, 'the other one was really running at the time');
    await b.waitFor(/^\[busy\] 机器人: OUT<<忙完/, 60_000, from);
    // Wait until this turn is recorded as ended, because later tests count finished turns
    await b.waitFor(/^\[busy\] 机器人: ✓ /, 30_000, from);
  });

  it('a group that is not enabled asks an admin privately and works only after the click; a group with outsiders answers nobody (INV-04)', async () => {
    const turns = rows(dataDir, "SELECT id FROM turns WHERE status = 'done'").length;
    let from = b.output.length;
    b.send('/as pm-bob');
    b.send('/thread other');
    b.send('/group ext-partner');
    b.send('看看订单');
    await b.waitFor(/^\[ext-partner\/other\] 机器人: 该群组包含外部成员，无法使用/, 30_000, from);
    b.send('/group new');
    b.send('看看订单');
    await b.waitFor(/^\[私聊 ops-carol\] 卡片 open:terminal:new: 启用：\/click/, 30_000, from);
    b.send('/click open:terminal:new open');
    await b.waitFor(/未生效：仅管理员可以更改长期权限/, 30_000, from);
    assert.equal(rows(dataDir, "SELECT id FROM turns WHERE status = 'done'").length, turns);
    b.send('/as ops-carol');
    b.send('/click open:terminal:new open');
    // Once enabled, the earlier question is answered automatically, without another @
    await b.waitFor(/^\[new\/other\] 机器人: 收到「看看订单」/, 60_000, from);
    await b.waitFor(/^\[new\/other\] 机器人: ✓ /, 30_000, from);
    from = b.output.length;
    assert.match(await turn(b, 'SCRIPT:look x'), /order-service/);
    // Even an enabled group stops working when an outsider joins
    th(dataDir, ['open', 'terminal:ext-partner']);
    b.send('/group ext-partner');
    b.send('现在呢');
    await b.waitFor(/^\[ext-partner\/other\] 机器人: 该群组包含外部成员/, 30_000, from);
  });

  it('read access withdrawn from a group applies to threads in progress from the next turn: not even the history of a repository already taken out can be read, and access given later applies as well', async () => {
    th(dataDir, ['revoke', 'terminal:hr', 'read', 'gitlab/hr/salary']);
    b.send('/group hr');
    b.send('/thread main');
    const out = await turn(b, 'SCRIPT:pay 再看看');
    assert.doesNotMatch(out, /\ninit\n/);
    const found = bash('th-repo search SALARY 2>&1; th-repo open salary 2>&1');
    lab.scripts.find = found;
    const gone = await turn(b, 'SCRIPT:find 搜一下');
    assert.match(gone, /Nothing found\n(?:Last sync.*\n)?salary is not among the repositories/);
    th(dataDir, ['grant', 'terminal:hr', 'read', 'gitlab/hr/salary']);
    assert.match(await turn(b, 'SCRIPT:find 再搜一下'), /projects\/salary\/pay\.csv:1:SALARY-TABLE/);
  });
});
