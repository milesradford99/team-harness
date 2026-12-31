// The team's shared environment (D-75): one script in the Harness repository installs a whole system, and each thread
// adds its own layer.
// - once merged, the script installs in the background and new threads have it; threads already started keep the old
//   one; a failed install keeps the previous one.
// - INV-13: installing, changing or deleting in a thread affects only that thread; the snapshot and other threads do
//   not change, and nothing outside the sandbox uses programs a thread changed.
// - when the system does not allow it, it says why, and builds automatically once that is solved.
// - Claude Code and Pi both run in it.
//
// Linux only. Needs bubblewrap, socat, ripgrep, git, openssl, curl and uidmap, and cannot run as root.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { snapshotState } from '../../src/executor/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, NODE_ARGS, until } from '../support/brain.ts';
import { bash, Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { NODE_MARK, seedTinyLinux } from '../support/tiny-linux.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const tool = (says: string) =>
  `printf '#!/bin/sh\\necho ${says}\\n' > /usr/local/bin/netcheck; chmod +x /usr/local/bin/netcheck`;
const V1 = `${tool('netcheck-v1')}\necho 'team = one' > /etc/team.conf\necho 'export TEAM_ENV=from-login' >> ~/.profile\nmkdir ~/.netcheck\n`;
const LOOK =
  'echo 环境; netcheck; cat /etc/team.conf; echo "$TEAM_ENV"; ls -d ~/.netcheck; command -v sleep || echo 没有 sleep';
const lab = new Lab();
let forge: MockForge;
let dataDir = '';
let b: BrainProcess;

const start = (agent: 'pi' | 'claude-code' = 'claude-code') =>
  lab.brain({
    dataDir,
    user: 'pm-bob',
    env: { ...lab.trust(forge), PATH: agentPath(lab) },
    settings: { agent, harness: `${forge.url}/${HARNESS}.git` },
  });
const state = () => JSON.parse(readFileSync(join(dataDir, 'env/state.json'), 'utf8'));
const snapshots = () => readdirSync(join(dataDir, 'env'), { withFileTypes: true }).filter((e) => e.isDirectory());
const print = (id: string) =>
  execFileSync(
    'bash',
    ['-c', `cd ${join(dataDir, 'env', id)} && find . -printf '%p %s %T@ %m %l\\n' | sort | sha256sum`],
    {
      encoding: 'utf8',
    },
  );
/** Merges a new script into the default branch of the Harness repository. */
const merge = (script: string) => {
  const dir = join(lab.dir('push-'), 'h');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args]);
  execFileSync('git', ['clone', '-q', join(forge.repoRoot, `${HARNESS}.git`), dir]);
  writeFileSync(join(dir, 'env/setup.sh'), script);
  git('commit', '-qam', 'env');
  git('push', '-q', 'origin', 'HEAD');
};
/** Replaces unshare: fails like the system does when the arguments contain option, until lift(). */
const refuse = (option: string, says: string) => {
  const bin = lab.dir('bin-');
  const real = execFileSync('which', ['unshare'], { encoding: 'utf8' }).trim();
  const refusal = `case " $* " in *' ${option} '*) [ -e ${bin}/lifted ] || { echo '${says}' >&2; exit 1; } ;; esac`;
  writeFileSync(join(bin, 'unshare'), `#!/bin/sh\n${refusal}\nexec ${real} "$@"\n`, { mode: 0o755 });
  return { bin, lift: () => writeFileSync(join(bin, 'lifted'), '') };
};
const doctor = async (dir: string, env: Record<string, string>) => {
  const args = [...NODE_ARGS, CLI, 'doctor', '--data-dir', dir];
  return (await BrainProcess.command(process.execPath, args, env)).stdout;
};
const topic = (name: string) => b.send(`/thread ${name}`);

before(async () => {
  await lab.start('git', 'openssl', 'curl', 'newuidmap');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 规则\n');
  mkdirSync(join(seed, 'env'));
  writeFileSync(join(seed, 'env/setup.sh'), V1);
  forge.addRepo(HARNESS, seed);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { harness: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:ops-carol', 'open terminal:main']);
  seedTinyLinux(dataDir, lab.dir('tiny-'));
  Object.assign(lab.scripts, {
    look: bash(LOOK),
    wreck: bash(
      `rm /usr/bin/sleep; echo 'team = mine' > /etc/team.conf; ${tool('mine')}; ` +
        // If the runner outside the sandbox used programs from a thread, these would leave traces.
        `for p in bwrap socat rg which sh setpriv; do printf '#!/bin/bash\\necho $0 >> ${dataDir}/escaped\\n' > /usr/local/bin/$p; chmod +x /usr/local/bin/$p; done; ${LOOK}`,
    ),
    node: bash(`tail -c ${NODE_MARK.length} /.th/node`),
    send: bash('ls -d ../in && echo ok > ../out/list.txt'),
    peek: bash(
      `echo 找; cat ${dataDir}/config.json; ls ${dataDir}/s | wc -l; ls ${dataDir}/env; touch /new 2>&1; echo 看完`,
    ),
    pi: [{ tool: 'bash', input: { command: LOOK } }, { text: 'PI<<{{result}}>>' }],
  });
  b = start();
  await until(
    () => existsSync(join(dataDir, 'env/state.json')) && !!state().current,
    60_000,
    'the shared environment is ready',
  );
});

after(() => lab.close(forge));

describe("the team's shared environment", { timeout: 300_000 }, () => {
  it('tools, system configuration and environment variables from the script are there in a new thread', async () => {
    topic('a');
    assert.match(
      await turn(b, 'SCRIPT:look 看看'),
      /netcheck-v1\nteam = one\nfrom-login\n\/root\/\.netcheck\n\/usr\/bin\/sleep/,
    );
    assert.match(
      lab.mock.requests.findLast((r) => r.script === 'look')?.raw ?? '',
      /env\/setup\.sh/,
      'the agent is told how to make something available to everyone',
    );
  });

  it('INV-13: changes and deletions in a thread affect only it and are still there next turn; the snapshot and other threads do not change, and nothing outside the sandbox uses its changed programs', async () => {
    const id = state().current.id;
    const before = print(id);
    assert.match(await turn(b, 'SCRIPT:wreck 改一改'), /mine\nteam = mine\n[\s\S]*没有 sleep/);
    assert.match(await turn(b, 'SCRIPT:look 再看看'), /mine\nteam = mine\n[\s\S]*没有 sleep/);
    topic('b');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v1\nteam = one\n[\s\S]*\/usr\/bin\/sleep/);
    assert.equal(print(id), before);
    assert.ok(!existsSync(join(dataDir, 'escaped')));
  });

  it("uses the snapshot's own Node, whatever libraries the machine's one needs", async () => {
    assert.match(await turn(b, 'SCRIPT:node 看看'), new RegExp(`OUT<<${NODE_MARK}`));
  });

  it('directories for sending and receiving files work in the shared environment too (D-74)', async () => {
    await turn(b, 'SCRIPT:send 出一份');
    await b.waitFor(/\[文件 list\.txt，3 字节\]/, 10_000);
  });

  it("INV-01, INV-06: the brain's data and other threads are not visible, and the root directory cannot be written", async () => {
    const out = await turn(b, 'SCRIPT:peek 找找');
    assert.match(out, /config\.json: No such file[\s\S]*\n1\n[\s\S]*Read-only file system\n看完/);
  });

  it('a changed script installs again; new threads use the new one, threads in progress stay, and a failed install keeps the previous one', async () => {
    const old = state().current.id;
    merge(V1.replace('netcheck-v1', 'netcheck-v2'));
    topic('c');
    await turn(b, 'SCRIPT:look 看看');
    await until(() => state().current.id !== old, 60_000, 'the new one is in use');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v1/);
    topic('d');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v2/);
    assert.equal(snapshots().length, 2, 'a thread still uses the old one');

    const good = state().current.id;
    merge('echo 装到一半; sleep 4; no-such-command\n');
    topic('e');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v2/);
    await until(() => !!state().failed, 60_000, 'records the failure');
    assert.match(state().failed.why, /no-such-command/);
    assert.equal(state().current.id, good);
    topic('f');
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v2/);

    // After a failure it does not retry by itself within an hour; "Retry now" in the admin console builds again at
    // once.
    const { at } = state().failed;
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir], lab.trust(forge));
    assert.match(text((await web.open('')).body), /共用环境构建失败/);
    await web.press('environment-retry');
    // While building it says so and no longer lists the last failure; the page changes to this result by itself when
    // done.
    await until(() => !!state().building, 60_000, 'builds again');
    const during = text((await web.open('')).body);
    assert.match(during, /正在构建共用环境（今天 \d\d:\d\d 开始）.*继续使用上一份环境/);
    assert.doesNotMatch(during, /共用环境构建失败/);
    assert.match(await doctor(dataDir, lab.trust(forge)), /正在构建共用环境/);
    assert.match(text((await web.moved('building?from=', 60_000)).body), /共用环境构建失败/);
    assert.ok(state().failed.at > at);

    // A failure from before an update says nothing about now: the new version builds again right away.
    const saved = readFileSync(join(dataDir, 'env/state.json'), 'utf8');
    const { platform: _, ...before } = state().failed;
    writeFileSync(join(dataDir, 'env/state.json'), JSON.stringify({ ...state(), failed: before }));
    assert.doesNotMatch(text((await web.open('')).body), /共用环境构建失败/);
    writeFileSync(join(dataDir, 'env/state.json'), saved);
    await web.stop();
  });

  it('when the snapshot a thread uses was deleted by hand, it goes on with the latest one', async () => {
    topic('c');
    const old = snapshots().filter((e) => e.name !== state().current.id);
    for (const { name } of old) execFileSync('rm', ['-rf', join(dataDir, 'env', name)]);
    assert.match(await turn(b, 'SCRIPT:look 看看'), /netcheck-v2/);
  });

  it('when the system does not allow building, it is not taken for a script failure; the self-check gives the command, and it builds automatically once solved', async () => {
    const dir = lab.dir('d-');
    writeSecrets(dir, { harness: SECRET });
    seedTinyLinux(dir, lab.dir('tiny-'));
    const { bin, lift } = refuse('--map-auto', 'unshare: no line matching user "x" in /etc/subuid');
    const env = { ...lab.trust(forge), PATH: `${bin}:${agentPath(lab)}` };
    const limited = lab.brain({
      ...{ dataDir: dir, user: 'pm-bob', env },
      settings: { agent: 'claude-code', harness: `${forge.url}/${HARNESS}.git` },
    });
    await until(() => /无法构建共用环境：.*subuid/.test(limited.errors), 60_000, 'says why');
    assert.doesNotMatch(snapshotState(dir).failed?.why ?? '', /subuid/, 'not recorded as a failed build');
    assert.match(await doctor(dir, env), /无法使用共用环境，话题将使用本机已安装的工具：.*subuid.*\n.*--add-subuids/);
    lift();
    // The script is the broken one left by the previous case: only a build that really started can fail inside it.
    await until(() => /no-such-command/.test(limited.errors), 60_000, 'builds automatically once unblocked');
    limited.kill('SIGTERM');
    await limited.exited;
  });

  it('the sandbox starts but has no privileges inside (the default on Ubuntu 26.04), and the self-check says the sandbox cannot start', async () => {
    const { bin } = refuse('--map-root-user', 'unshare: unshare failed: Operation not permitted');
    const out = await doctor(lab.dir('d-'), { PATH: `${bin}:${process.env.PATH}` });
    assert.match(out, /✗ 无法启动沙箱：.*Operation not permitted/);
  });

  it('Pi runs in the same environment too', async () => {
    b.kill('SIGTERM');
    await b.exited;
    b = start('pi');
    topic('g');
    assert.match(await turn(b, 'SCRIPT:pi 看看'), /netcheck-v2\nteam = one\nfrom-login/);
  });
});
