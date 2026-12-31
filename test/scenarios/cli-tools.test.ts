// Official command-line programs (D-79) with a real service, sandbox and download: the agent types the command in the
// sandbox, and it runs on the server.
// - credentials exist only in the tool process (INV-01, INV-17); versions and checksums are fixed, and nothing is taken
//   from the shared environment.
// - queries run directly; writes open an approval request with the full command, and once approved it can run only as
//   written, once (INV-08).
//
// Needs Linux, bubblewrap, socat, ripgrep and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createToolRunner } from '../../src/executor/index.ts';
import { BUILTINS, parseTool, Runs } from '../../src/tools/index.ts';
import type { BrainProcess } from '../support/brain.ts';
import { bash, Lab, NO_LOGINS, rows, setupAccess, TURN_END, th, turn, writeSecrets } from '../support/lab.ts';
import { placeOpencli } from '../support/opencli.ts';

const SECRET = `clisecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab([[/The access that was missing before has been approved/, 'redo']]);
let dataDir = '';
let b: BrainProcess;
let files: Server;
let at = '';
let archive: Buffer;
let fetched = 0;

/** A fake official program: prints its arguments one per line, then tries to print the credential. */
const PROGRAM = `#!/bin/sh
echo "真的命令行"; for a in "$@"; do echo "[$a]"; done
echo "凭据 $CLOUD_SECRET"
for a in "$@"; do a=\${a#file://}; if [ -f "$a" ]; then echo "大小 $(wc -c < "$a")"; head -c 200 "$a"; fi; done
`;

function manifest(over: object = {}) {
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const all = [{ url: `${at}/cloud-1.0.tgz`, sha256, bin: 'cloud-1.0/bin' }];
  const download = Object.fromEntries(['linux-x64', 'linux-arm64'].map((k) => [k, all]));
  return {
    description: '云平台',
    cli: { command: 'cloud', download, read: ['* get*', '* list*'], write: ['* get-secret*'], refuse: ['--profile'] },
    keys: { CLOUD_SECRET: 'cloud' },
    resources: ['vm', 'log'],
    ...over,
  };
}

function enable(name: string, m: object, level = 'all') {
  const dir = join(lab.dir('tool-'), name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'tool.json'), JSON.stringify(m));
  return th(dataDir, ['tool', 'enable', dir, '--for', level, '--yes']);
}

async function run(command: string, name = 'cmd') {
  lab.scripts[name] = bash(command, '做完了 {{result}}');
  const said = await turn(b, `SCRIPT:${name}`);
  return lab.mock.requests.findLast((r) => r.script === name && r.lastToolResult !== undefined)?.lastToolResult ?? said;
}
const calls = () => rows(dataDir, 'SELECT * FROM tool_calls ORDER BY id');

before(async () => {
  await lab.start('curl', 'tar');
  const src = lab.dir('src-');
  mkdirSync(join(src, 'cloud-1.0/bin'), { recursive: true });
  writeFileSync(join(src, 'cloud-1.0/bin/cloud'), PROGRAM, { mode: 0o755 });
  archive = execFileSync('tar', ['-czf', '-', '-C', src, 'cloud-1.0']);
  files = createServer((_, res) => {
    fetched++;
    res.end(archive);
  });
  await new Promise<void>((done) => files.listen(0, '127.0.0.1', done));
  at = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { cloud: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main', 'open terminal:other']);
  enable('cloud', manifest());
  b = lab.brain({ dataDir, user: 'dev-alice' });
});
after(async () => {
  files.close();
  await lab.close();
});

describe('official command-line programs', { timeout: 300_000 }, () => {
  it('typing the command: arguments arrive as typed and the credential is hidden; the system prompt says it can be used directly', async () => {
    const out = await run(
      `cloud vm list --filter "it's 一台" --q '$HOME' | tail -4; printf 'a\\nb' | cloud log get --query - | head -5; command -v cloud`,
    );
    assert.match(out, /\[it's 一台\]\n\[--q\]\n\[\$HOME\]\n凭据/);
    assert.match(out, /真的命令行\n\[log\]\n\[get\]\n\[--query\]\n\[a\n/);
    assert.match(await run('cloud vm list'), /凭据 \*\*\*/);
    const everything = lab.mock.requests.map((r) => r.raw).join('') + b.output + JSON.stringify(calls());
    assert.ok(!everything.includes(SECRET));
    const system = lab.mock.requests.findLast((r) => r.script === 'cmd')?.raw ?? '';
    assert.match(system, /- cloud: 云平台 \(run the command cloud directly, available: vm, log\)/);
    const last = calls().at(-1);
    assert.deepEqual(
      [last?.action, last?.resource, last?.access, last?.keys, JSON.parse(String(last?.params_json))],
      ['vm list', 'tools/cloud/vm', 'read', 'cloud', { 命令: 'cloud vm list' }],
    );
    assert.equal(fetched, 1, 'downloaded only once');
  });

  it('a - on its own arrives as typed, and one after an option becomes standard input', async () => {
    const out = await run('echo 甲 | cloud vm list - --q - | head -6');
    assert.match(out, /\[list\]\n\[-\]\n\[--q\]\n\[甲/);
  });

  it('commands that are not open, or that switch identity, do not run, and it says why', async () => {
    const before = calls().length;
    const out = await run('cloud disk list; cloud vm list --profile prod; cloud --region x vm list; cloud --help');
    for (const said of [
      /cloud disk 未开放，可用：vm、log/,
      /不允许使用参数 --profile/,
      /参数应写在命令之后/,
      /Read-only, run right away/,
    ])
      assert.match(out, said);
    assert.equal(calls().length, before);
  });

  it('INV-08: a write opens a request with the full command; once approved, not a word may change, and it runs as written only once', async () => {
    lab.scripts.redo = bash(
      'cloud vm delete --id i-2; cloud vm delete --id i-1; cloud vm delete --id i-1',
      '{{result}}',
    );
    const from = b.output.length;
    assert.match(await run('cloud vm delete --id i-1'), /没有 tools\/cloud\/vm 的写入权限.*已提交申请/);
    const line = await b.waitFor(/^\[私聊 ops-carol\] 卡片 [A-Z2-9]{6}: .*申请执行 cloud vm delete/, 30_000, from);
    const id = /卡片 ([A-Z2-9]{6}):/.exec(line)?.[1] as string;
    await b.waitFor(new RegExp(`卡片 ${id}: 拒绝：`), 30_000, from);
    assert.match(b.output.slice(from), /命令：cloud vm delete --id i-1\n/);
    const click = b.output.length;
    b.send('/as ops-carol');
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, click);
    b.send('/as dev-alice');
    const writes = calls().filter((c) => c.action === 'vm delete');
    assert.deepEqual(
      writes.map((c) => [JSON.parse(String(c.params_json)).命令, c.outcome]),
      [
        ['cloud vm delete --id i-1', 'denied'],
        ['cloud vm delete --id i-2', 'denied'],
        ['cloud vm delete --id i-1', 'ok'],
        ['cloud vm delete --id i-1', 'denied'],
      ],
    );
    // One that sounds like a read but returns a secret needs approval too.
    assert.match(await run('cloud vm get-secret --id 1'), /写入权限/);
  });

  it('workspace files named in the command go along; files outside the workspace, links to the outside and files that would cover the program do not', async () => {
    const out = await run(
      `mkdir -p up; echo 报表一 > up/a.csv; cloud vm list ./up/a.csv --q=file://up/a.csv | tail -4; head -c 3000000 /dev/zero > big.bin; cloud vm list big.bin | grep -a 大小`,
    );
    assert.match(out, /大小 10\n报表一\n[\s\S]*大小 3000000/);
    const link = await run(
      `ln -sf ${dataDir}/brain.db out.db; cloud vm list out.db; cloud vm list ${dataDir}/brain.db`,
    );
    assert.doesNotMatch(link, /大小/);
    const bad = await run('echo {} > tool.json; cloud vm list tool.json; echo x > .rc; cloud vm list --q file://.rc');
    assert.match(bad, /tool\.json 与工具自己的文件重名[\s\S]*只能引用工作区中的文件/);
    assert.match(await run('head -c 21000000 /dev/zero > huge; cloud vm list huge'), /合计超过 20 MB/);
  });

  it("INV-08: approval covers the file content at that time, and a change needs a new request; the record has the file's digest", async () => {
    const send = 'cloud vm import up.txt';
    lab.scripts.redo = bash(`echo 换掉了 > up.txt; ${send}; echo 第一版 > up.txt; ${send} | tail -2`, '{{result}}');
    const from = b.output.length;
    await run(`echo 第一版 > up.txt; ${send}`);
    const line = await b.waitFor(/^\[私聊 ops-carol\] 卡片 [A-Z2-9]{6}: .*申请执行 cloud vm import/, 30_000, from);
    const id = /卡片 ([A-Z2-9]{6}):/.exec(line)?.[1] as string;
    await b.waitFor(new RegExp(`卡片 ${id}: 拒绝：`), 30_000, from);
    assert.match(b.output.slice(from), /文件 up\.txt：10 字节，SHA-256 [0-9a-f]{64}\n第一版/);
    const click = b.output.length;
    b.send('/as ops-carol');
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, click);
    b.send('/as dev-alice');
    const seen = calls().filter((c) => c.action === 'vm import up.txt' || c.action === 'vm import');
    assert.deepEqual(
      seen.map((c) => c.outcome),
      ['denied', 'denied', 'ok'],
    );
    assert.match(String(seen.at(-1)?.params_json), /文件 up\.txt.*SHA-256/);
    assert.match(b.output.slice(click), /大小 10\n第一版/);
  });

  it('two accounts use their own names, and it does not guess; the command disappears when disabled', async () => {
    enable('cloud-test', manifest({ description: '测试账号' }));
    th(dataDir, ['tool', 'off', 'cloud']);
    enable('cloud-prod', manifest({ description: '生产账号' }));
    const out = await run('cloud-test vm list | head -1; cloud-prod vm list | head -1; cloud vm list');
    assert.match(out, /真的命令行\n真的命令行\n[\s\S]*(?:cloud: (?:command )?not found|command not found: cloud)/);
    th(dataDir, ['tool', 'off', 'cloud-prod']);
    assert.match(
      await run('cloud vm list | head -1; cloud-prod vm list'),
      /真的命令行\n[\s\S]*(?:cloud-prod: (?:command )?not found|command not found: cloud-prod)/,
    );
  });
});

it('INV-17: does not run when the download does not match the fixed checksum', async () => {
  const dir = lab.dir('d2-');
  const runs = new Runs(createToolRunner(dir), () => SECRET, NO_LOGINS);
  const m = manifest();
  const tool = parseTool('cloud', [{ path: 'tool.json', content: JSON.stringify(m) }]);
  const good = archive;
  archive = Buffer.concat([good, Buffer.from('x')]);
  await assert.rejects(runs.exec(tool, ['vm', 'list']), /校验和与声明的不一致/);
  assert.ok(!existsSync(join(dir, 'programs', createHash('sha256').update(good).digest('hex'))));
  archive = good;
  assert.match((await runs.exec(tool, ['vm', 'list'])).text, /真的命令行/);
});

it('built-in Alibaba Cloud: registers the log plugin and gives the credential and region to the official program', async () => {
  // The real one is not downloaded: a fake at the fixed location shows whether the launcher works.
  const dir = lab.dir('d3-');
  const [main, sls] = BUILTINS.aliyun?.cli?.download?.[`linux-${process.arch}` as 'linux-x64'] ?? [];
  assert.ok(main && sls);
  const put = (sha: string, name: string, text: string) => {
    mkdirSync(join(dir, 'programs', sha), { recursive: true });
    writeFileSync(join(dir, 'programs', sha, name), text, { mode: 0o755 });
  };
  const script =
    '#!/bin/sh\necho "$@ $ALIBABA_CLOUD_REGION_ID $ALIBABA_CLOUD_ACCESS_KEY_SECRET"; cat $HOME/.aliyun/plugins/manifest.json; exit 3\n';
  put(main.sha256, 'aliyun', script);
  put(sls.sha256, 'aliyun-cli-sls', '');
  const env = { ALIBABA_CLOUD_REGION_ID: 'cn-hangzhou', ALIBABA_CLOUD_ACCESS_KEY_ID: 'LTAI1' };
  const keys = { ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'aliyun' };
  const content = JSON.stringify({ description: 'x', use: 'aliyun', env, keys, resources: ['sls'] });
  const tool = parseTool('aliyun', [{ path: 'tool.json', content }]);
  const r = await new Runs(createToolRunner(dir), () => SECRET, NO_LOGINS).verify(tool);
  assert.ok(!r.ok, 'the exit code comes back');
  assert.match(r.text, /sts GetCallerIdentity cn-hangzhou \*\*\*/);
  assert.ok(r.text.includes(join(dir, 'programs', sls.sha256)), r.text);
});

describe('built-in OpenCLI (D-93)', { timeout: 120_000 }, () => {
  const tool = (resources: string[]) =>
    parseTool('opencli', [
      { path: 'tool.json', content: JSON.stringify({ description: 'x', use: 'opencli', resources }) },
    ]);

  function fake() {
    const dir = lab.dir('d4-');
    const main =
      "import dep from 'ws'; console.log(dep, process.argv.slice(2).join(' '), Object.keys(process.env).filter((k) => /^SITE_.*_ADDR$/.test(k)).join())";
    placeOpencli(dir, main);
    return dir;
  }

  it('separately downloaded packages fit together; no credential needed, and verifying the connection queries the first open site', async () => {
    const r = await new Runs(createToolRunner(fake()), () => undefined, NO_LOGINS).verify(tool(['36kr', 'hackernews']));
    assert.ok(r.ok, r.text);
    assert.match(r.text, /^依赖找到了 36kr news SITE_36KR_1_ADDR,SITE_36KR_2_ADDR,SITE_HACKERNEWS_1_ADDR/);
  });

  it('INV-17: connects only to open sites; a site removed by an upgrade does not affect the rest', () => {
    const t = tool(['36kr', 'gone']);
    assert.deepEqual(Object.values(t.connect), ['www.36kr.com:443', '36kr.com:443']);
    assert.deepEqual([t.resources, t.cli?.read], [['36kr'], ['36kr news']]);
    assert.equal(t.actions.write, undefined);
    assert.throws(() => tool(['gone']), /没有可用的站点，可选：.*eastmoney/);
  });
});
