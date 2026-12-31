// Where a thread's working directory comes from and when it is reclaimed (D-75):
// - a new thread has docs/ from the Harness repository and a skill for changing the shared environment's script, with
//   the default script inside;
// - after 30 quiet days, the working directory and installed software are removed while the conversation can carry on;
//   the next use prepares it again and says so;
// - ones used recently, taken over by someone or with unpushed changes are left alone.
//
// Linux only. Needs bubblewrap, socat, ripgrep, git, openssl, curl and uidmap, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { TopicLocks } from '../../src/session/index.ts';
import { type BrainProcess, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { seedTinyLinux } from '../support/tiny-linux.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
/** This file appears if a command planted by the agent ran outside the sandbox. */
const TRAP = `/tmp/th-trap-${process.pid}`;
const LOGO = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
const lab = new Lab();
let forge: MockForge;
let dataDir = '';
let b: BrainProcess;

const start = () =>
  lab.brain({
    dataDir,
    user: 'pm-bob',
    env: lab.trust(forge),
    settings: { harness: `${forge.url}/${HARNESS}.git` },
  });
const topic = (name: string) => b.send(`/thread ${name}`);
const keyOf = (name: string) =>
  String(rows(dataDir, `SELECT session_key FROM topics WHERE thread_key LIKE '%"${name}"]'`)[0]?.session_key);
const ws = (name: string) => join(dataDir, 's', keyOf(name), 'ws');

/** Pretends a thread was last used 31 days ago. */
function age(name: string) {
  const then = new Date(Date.now() - 31 * 24 * 3600_000);
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  const key = `%"${name}"]`;
  db.prepare('UPDATE topics SET created_at = ? WHERE thread_key LIKE ?').run(then.toISOString(), key);
  db.prepare('UPDATE turns SET created_at = ?1, ended_at = ?1 WHERE thread_key LIKE ?2').run(then.toISOString(), key);
  db.close();
  for (const f of ['transcript.json', 'runner.json']) utimesSync(join(dataDir, 's', keyOf(name), f), then, then);
}

before(async () => {
  await lab.start('git', 'openssl', 'curl', 'newuidmap');
  const shop = lab.dir('shop-');
  writeFileSync(join(shop, 'price.txt'), 'price=1\n');
  forge = new MockForge(lab.dir('forge-'), SECRET, { seed: shop });
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 规则\n');
  mkdirSync(join(seed, 'env'));
  writeFileSync(join(seed, 'env/setup.sh'), "echo 'team = one' > /etc/team.conf\n");
  mkdirSync(join(seed, 'docs/流程'), { recursive: true });
  writeFileSync(join(seed, 'docs/流程/发布.md'), '周四发布\n');
  writeFileSync(join(seed, 'docs/logo.png'), LOGO);
  forge.addRepo(HARNESS, seed);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { harness: SECRET, code: SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'code', resources: ['acme/order-service'] })],
    ['admin add terminal:ops-carol', 'open terminal:main'],
  );
  seedTinyLinux(dataDir, lab.dir('tiny-'));
  Object.assign(lab.scripts, {
    look: bash(
      'echo 开始; cat docs/流程/发布.md; wc -c < docs/logo.png; grep -e ^name: -e ^node= .claude/skills/team-harness-environment/SKILL.md',
    ),
    // A read-only directory cannot simply be deleted; Go's module cache is like that.
    work: bash(
      "echo 'team = mine' > /etc/team.conf; mkdir -p ~/ro/a ro/a; " +
        'echo 1 > ~/ro/a/f; echo 1 > ro/a/f; chmod -R a-w ~/ro ro; echo 做了一半',
    ),
    wip: bash('th-repo open order-service 2>&1; echo wip > projects/order-service/wip; echo 改了没提交'),
    // A command planted in the configuration must not run when the brain checks for changes outside the sandbox.
    commit: bash(
      'th-repo open order-service 2>/dev/null && cd projects/order-service && echo 3 > price.txt && git -c user.name=t -c user.email=t@t.invalid commit -qam x && ' +
        `git config core.fsmonitor 'touch ${TRAP}; false' && git config filter.t.clean 'touch ${TRAP}; cat' && ` +
        "echo '* filter=t' > .git/info/attributes; echo 提交了没推送",
    ),
    back: bash(
      'echo 开始; th-repo open order-service 2>/dev/null; cat projects/order-service/price.txt /etc/team.conf; ls projects/order-service; ls -d ro ~/ro; cat docs/流程/发布.md; true',
    ),
  });
  b = start();
  const state = join(dataDir, 'env/state.json');
  await until(
    () => existsSync(state) && !!JSON.parse(readFileSync(state, 'utf8')).current,
    60_000,
    'the shared environment is ready',
  );
});

after(() => {
  // The one taken over was not reclaimed; its read-only directory must be changed back before it can be deleted.
  execFileSync('chmod', ['-R', 'u+rwX', join(dataDir, 's', keyOf('taken'))]);
  return lab.close(forge);
});

describe("a thread's working directory", { timeout: 300_000 }, () => {
  it("a new thread has the team's documents, with binary files intact, and the skill for changing the install script", async () => {
    topic('recent');
    const out = await turn(b, 'SCRIPT:look 看看');
    assert.match(out, new RegExp(`周四发布\\n${LOGO.length}\\nname: team-harness-environment\\nnode=`));
    assert.match(lab.mock.requests.findLast((r) => r.script === 'look')?.raw ?? '', /# Team documents/);
  });

  it('reclaimed after 30 quiet days; the next use prepares it again and says so, and the conversation carries on; ones used recently, taken over or with unpushed changes are left alone', async () => {
    for (const name of ['old', 'taken']) {
      topic(name);
      assert.match(await turn(b, 'SCRIPT:work 改一改'), /做了一半/);
    }
    for (const name of ['wip', 'commit']) {
      topic(name);
      assert.match(await turn(b, `SCRIPT:${name} 改代码`), /没提交|没推送/);
    }
    b.kill('SIGTERM');
    await b.exited;
    rmSync(TRAP, { force: true });
    for (const name of ['old', 'taken', 'wip', 'commit']) age(name);
    const locks = new TopicLocks(join(dataDir, 'locks'));
    assert.ok(locks.acquire(keyOf('taken')).ok);
    // After reclaiming, the code must be the latest, not a month-old mirror.
    const clone = join(lab.dir('push-'), 'c');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { stdio: 'ignore' });
    git('clone', '-q', join(forge.repoRoot, 'acme/order-service.git'), clone);
    writeFileSync(join(clone, 'price.txt'), 'price=2\n');
    git('-C', clone, 'commit', '-qam', 'price');
    git('-C', clone, 'push', '-q', 'origin', 'HEAD');

    b = start();
    await until(() => !existsSync(ws('old')) && !readdirSync(join(dataDir, 'gone')).length, 30_000, 'reclaimed');
    assert.ok(existsSync(ws('recent')));
    assert.ok(existsSync(join(ws('taken'), 'ro/a/f')));
    assert.ok(existsSync(join(ws('wip'), 'projects/order-service/wip')), 'uncommitted changes stay');
    assert.equal(
      readFileSync(join(ws('commit'), 'projects/order-service/price.txt'), 'utf8'),
      '3\n',
      'unpushed commits stay',
    );
    assert.ok(!existsSync(TRAP), 'INV-01: no configuration written by the agent ran outside the sandbox');
    locks.release(keyOf('taken'));

    assert.throws(() => th(dataDir, ['takeover', keyOf('old')]), /工作目录已回收/);
    topic('old');
    const out = await turn(b, 'SCRIPT:back 接着做');
    assert.match(out, /price=2\nteam = one\nprice\.txt\n[\s\S]*周四发布/);
    assert.match(b.output, /工作目录已重新准备/);
    const from = b.output.length;
    assert.match(await turn(b, '还记得吗'), /第 3 轮对话/);
    assert.doesNotMatch(b.output.slice(from), /工作目录已重新准备/);
  });
});
