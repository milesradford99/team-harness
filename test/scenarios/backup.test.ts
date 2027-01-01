// The full drill of backup and restore (D-120): back up while the service runs, restore into another directory, add the
// credentials and start; tasks, permissions, notes and local projects are all there.
// - the backup has no credentials and no sign-in keys of the task page (INV-01);
// - work in progress during the backup does not run again by itself; old threads go on, and the agent knows its earlier
//   working directory is gone.
//
// Needs Linux, bubblewrap, socat, ripgrep, git and tar, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { LOCAL_HARNESS, useLocalHarness } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { type BrainProcess, configure } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
/** The task page's sign-in keys are raw bytes in the database. */
const DEVICE = randomBytes(32);
const NOTE = '---\nname: 对账\ndescription: 对账先看时区\nmetadata:\n  type: feedback\n---\n\nNOTE-BODY\n';
const lab = new Lab();
let path = '';
let old = '';
let file = '';
let b: BrainProcess;

const start = (dataDir: string) =>
  lab.brain({ dataDir, user: 'dev-dan', settings: { harness: LOCAL_HARNESS }, env: { PATH: path } });
const say = (thread: string, script: string) => {
  b.send(`/thread ${thread}`);
  return turn(b, `SCRIPT:${script} 做一下`);
};
const push = (what: string) =>
  `git add . && git commit -qm ${what} && git push -q -u origin HEAD && git status -sb; echo 完`;
const git = (dataDir: string, ref: string) =>
  execFileSync('git', ['--git-dir', join(dataDir, 'local', ref), 'log', '--all', '--format=%s'], { encoding: 'utf8' });

before(async () => {
  await lab.start('git', 'tar');
  path = agentPath(lab);
  old = lab.dir('old-');
  configure(old, { modelUrl: lab.modelUrl });
  writeSecrets(old, { model: SECRET, github: SECRET });
  await useLocalHarness(old, { channel: 'terminal', id: 'ops-carol', name: 'ops-carol' });
  setupAccess(old, [], ['admin add terminal:ops-carol', 'open terminal:main', 'grant terminal:dev-dan write 业务']);
  Object.assign(lab.scripts, {
    make: [
      { tool: 'mcp__team__create_project', input: { name: 'recon', about: '对账' } },
      {
        tool: 'Bash',
        input: {
          command: `git clone -q team-harness://recon projects/recon && cd projects/recon && echo PRICE-1 > a && ${push('first')}`,
          description: 'x',
        },
      },
      { text: '建好了' },
    ],
    learn: bash(`echo ${Buffer.from(NOTE).toString('base64')} | base64 -d > ../notes/global/recon.md`, '记住了'),
    slow: bash('echo 开始; sleep 300'),
    back: bash(
      `th-repo open recon 2>/dev/null; cat projects/recon/a; cd projects/recon && echo PRICE-2 > a && ${push('second')}`,
    ),
  });
});
after(() => lab.close());

describe('backup and restore', { timeout: 300_000 }, () => {
  it('INV-01: backs up into one file while the service runs, without credentials or sign-in keys, readable only by this account', async () => {
    b = start(old);
    await say('t1', 'make');
    await say('t1', 'learn');
    b.send('/thread busy');
    b.send('SCRIPT:slow 做一下');
    await b.waitFor(/机器人: .*(sleep|开始|正在)/);
    const db = new DatabaseSync(join(old, 'brain.db'), { timeout: 5000 });
    db.exec('CREATE TABLE task_page_devices (id TEXT PRIMARY KEY, key BLOB NOT NULL)');
    db.prepare('INSERT INTO task_page_devices VALUES (?, ?)').run('d', DEVICE);
    db.close();

    const to = lab.dir('to-');
    const said = th(old, ['backup', to]);
    const [name = '', ...more] = readdirSync(to);
    file = join(to, name);
    assert.deepEqual(more, []);
    assert.match(said, new RegExp(`已备份到 ${file}`));
    assert.match(said, /不包含：凭据/);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    const look = lab.dir('look-');
    execFileSync('tar', ['-xzf', file, '-C', look]);
    const files = readdirSync(look, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    assert.ok(files.some((f) => f.name === 'brain.db'));
    for (const f of files) {
      const body = readFileSync(join(f.parentPath, f.name));
      assert.ok(!body.includes(SECRET) && !body.includes(DEVICE), f.name);
    }
  });

  it('restored into another directory and started with the credentials added: threads, notes, local projects and permissions are there, and unfinished work does not run again', async () => {
    // What was withdrawn after the backup is back in effect after restoring, so it must remind people to check.
    th(old, ['revoke', 'terminal:dev-dan', 'write', '业务']);
    await lab.killBrains();

    const to = join(lab.dir('new-'), 'd');
    const said = th(to, ['restore', file]);
    assert.match(said, /key set model --data-dir .*模型服务的 API Key/);
    assert.match(said, /key set github/);
    assert.match(said, /撤销的权限会重新生效/);
    assert.match(said, /未完成的 1 个任务已中断/);
    assert.deepEqual(readdirSync(to).sort(), ['brain.db', 'config.json', 'local']);
    writeSecrets(to, { model: SECRET });

    b = start(to);
    const out = await say('t1', 'back');
    assert.match(out, /PRICE-1/);
    assert.match(out, /工作目录已重新准备/);
    assert.match(git(to, 'recon.git'), /second/, 'write access and git addresses still work');
    assert.doesNotMatch(git(old, 'recon.git'), /second/);
    assert.match(git(to, 'harness.git'), /笔记：对账/);
    const raw = lab.mock.requests.findLast((r) => r.script === 'back')?.raw ?? '';
    assert.match(raw, /changes that were not pushed are gone/);
    assert.match(raw, /recon\.md/, 'the notes index is still there');
    assert.equal(lab.mock.requests.filter((r) => r.script === 'slow').length, 1);
    assert.deepEqual(
      rows(to, `SELECT status FROM turns WHERE prompt LIKE '%slow%'`).map((r) => r.status),
      ['interrupted'],
    );
    assert.ok(existsSync(join(to, 's')));
  });
});
