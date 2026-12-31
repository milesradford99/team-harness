// A Harness repository kept on this machine (D-87): created with one click in the setup wizard without a code platform;
// rules are edited on the web page, and an agent's changes need an admin's approval; each group's notes are in it too,
// out of the agent's sight; after moving it to a code platform and back, the rules, notes and history are all there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { readSettings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS } from '../support/brain.ts';
import { bash, Lab, setupAccess, TURN_END, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { text, WebClient } from '../support/web-client.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const URL = 'team-harness://harness';
const NOTE = '---\nname: 对账\ndescription: 对账先看时区\nmetadata:\n  type: feedback\n---\n\nNOTE-BODY\n';

const lab = new Lab([[/dev-dan writes to local\/harness \(request/, 'rule']]);
let forge: MockForge;
let path = '';
let dataDir = '';
let web: WebClient | undefined;

const tried = (cmd: string) => bash(`exec 2>&1; ${cmd}; echo 完`);
/** The copy kept by the service. */
const git = (...args: string[]) =>
  execFileSync('git', ['--git-dir', join(dataDir, 'local/harness.git'), ...args], { encoding: 'utf8' }).trim();
const last = (script: string) => lab.mock.requests.findLast((r) => r.script === script)?.raw ?? '';
const stop = async (b: BrainProcess) => {
  b.kill('SIGTERM');
  await b.exited;
};
/** Closes the previous one if still open: a failed earlier case leaves no processes. */
async function open(dir: string): Promise<WebClient> {
  await web?.stop();
  web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dir], lab.trust(forge));
  return web;
}
const start = () =>
  lab.brain({
    dataDir,
    user: 'pm-bob',
    settings: { harness: readSettings(dataDir)?.harness as string },
    env: { ...lab.trust(forge), PATH: path },
  });
function say(b: BrainProcess, at: string, who: string, script: string): Promise<string> {
  const [group, thread] = at.split('/');
  for (const l of [`/group ${group}`, `/thread ${thread}`, `/as ${who}`]) b.send(l);
  return turn(b, `SCRIPT:${script} 做一下`);
}

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  path = agentPath(lab);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  forge.addRepo('acme/harness', undefined, { empty: true });
  dataDir = lab.dir('lh-');
  writeSecrets(dataDir, {});
  configure(dataDir, { modelUrl: lab.modelUrl });
  setupAccess(
    dataDir,
    [],
    ['admin add terminal:ops-carol', 'open terminal:main', 'open terminal:other', 'grant terminal:dev-dan write 业务'],
  );
  // The earlier steps count as done, or the wizard would not stop here.
  const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
  db.exec('CREATE TABLE setup_marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const k of ['model-ok', 'finished']) db.prepare('INSERT INTO setup_marks VALUES (?, ?)').run(k, '1');
  db.close();
  Object.assign(lab.scripts, {
    learn: bash(`echo ${Buffer.from(NOTE).toString('base64')} | base64 -d > ../notes/global/recon.md`, '记住了'),
    look: tried(
      `ls projects 2>&1; git ls-remote ${URL}; git clone -q ${URL} h && git -C h branch -r && cat h/README.md`,
    ),
    rule: tried(
      `rm -rf r; git clone -q ${URL} r && cd r && echo '- AGENT-RULE' >> AGENTS.md && git commit -qam 加一条规则 && git push -q; git status -sb`,
    ),
    taken: [
      { tool: 'mcp__team__create_project', input: { name: 'harness', about: '用途' } },
      { text: '工具说：{{result}}' },
    ],
  });
});
after(async () => {
  await web?.stop();
  await lab.close(forge);
});

describe('a Harness repository kept on this machine', { timeout: 600_000 }, () => {
  it('without a code platform, the wizard picks this machine by default and creates it with one click; rules are edited on the web page, without overwriting what someone else changed first', async () => {
    const web = await open(dataDir);
    const page = await web.open('guide/harness');
    assert.ok(page.body.includes('href="guide/harness?on=local" aria-current="true"'));
    assert.match(text(page.body), /不需要代码平台账号/);
    assert.match(text((await web.open('guide/harness?on=github')).body), /创建一个空的私有仓库/);
    await web.open('guide/harness');
    const done = await web.press('harness-local');
    assert.match(text(done.body), /Harness 仓库已创建/);
    assert.equal(readSettings(dataDir)?.harness, URL);
    assert.match(git('show', 'main:env/setup.sh'), /apt-get install/);
    assert.match(git('show', 'main:README.md'), /由管理员批准/);
    assert.doesNotMatch(git('show', 'main:README.md'), /PR/);
    assert.match(text(await web.part('harness-checks')), /Harness 仓库读写正常，保存在本机/);
    assert.doesNotMatch(await web.part('harness-checks'), /保护/);

    const at = git('rev-parse', 'main');
    assert.ok(done.body.includes(at) && /Working agreement/.test(done.body));
    const saved = await web.press('harness-rules', { at, rules: '# 规则\r\n\r\n- WEB-RULE <b>&amp;' });
    assert.match(text(saved.body), /团队规则已保存/);
    assert.equal(git('show', 'main:AGENTS.md'), '# 规则\n\n- WEB-RULE <b>&amp;');
    const late = await web.press('harness-rules', { at, rules: 'LATE-RULE' });
    assert.match(text(late.body), /尚未保存/);
    assert.match(late.body, /LATE-RULE/, 'what was written is still there');
    assert.match(git('show', 'main:AGENTS.md'), /WEB-RULE/);
    assert.match(text((await web.open('repos')).body), /harness 团队规则、技能和笔记/);
    assert.match(text((await web.press('project-delete', { name: 'harness' })).body), /请在“通用设置”中修改/);
  });

  it("INV-04, INV-06: rules apply to new threads; the repository is not placed in threads, a clone does not show the groups' notes, and knowing a commit ID does not fetch it either", async () => {
    const b = start();
    await say(b, 'main/t1', 'pm-bob', 'learn');
    assert.match(last('learn'), /WEB-RULE/);
    assert.match(git('ls-tree', '-r', '--name-only', 'memory'), /^global\/\S*recon\.md$/m);
    const seen = await say(b, 'other/t2', 'dev-dan', 'look');
    assert.match(seen, /refs\/heads\/main/);
    assert.match(seen, /# Harness 仓库/, 'it can be cloned');
    assert.doesNotMatch(seen, /memory\n|refs\/heads\/memory/);
    assert.match(seen, /cannot access 'projects'/, "not placed in the thread: its mirror has the groups' notes");

    const note = git('rev-parse', 'memory');
    lab.scripts.steal = tried(
      `git clone -q ${URL} s; cd s; for v in 0 2; do git -c protocol.version=$v fetch -q origin ${note}; done; git cat-file -t ${note}; git push -q origin HEAD:refs/heads/memory`,
    );
    // An admin can write this repository, and still cannot see or push them.
    const stolen = await say(b, 'other/t3', 'ops-carol', 'steal');
    assert.match(stolen, /(unadvertised object \w+\s[\s\S]*){2}/);
    assert.match(stolen, /could not get object info/);
    assert.match(stolen, /deny updating a hidden ref/);
    assert.equal(git('rev-parse', 'memory'), note);
    assert.match(await say(b, 'other/t4', 'dev-dan', 'taken'), /The name harness is taken/);
    await stop(b);
  });

  // Nor can someone who can permanently write every business repository (dev-dan): team rules apply to every thread.
  it("INV-12: an agent's change to the rules needs an admin's approval, runs again automatically after it, and applies to new threads", async () => {
    const b = start();
    const at = b.output.length;
    await say(b, 'main/t5', 'dev-dan', 'rule');
    assert.doesNotMatch(git('show', 'main:AGENTS.md'), /AGENT-RULE/);
    await b.waitFor(/私聊 ops-carol[\s\S]*卡片 [A-Z2-9]{6}: dev-dan 申请写入 harness/, 30_000, at);
    const id = /卡片 ([A-Z2-9]{6}): dev-dan 申请写入 harness/.exec(b.output.slice(at))?.[1];
    b.send('/as ops-carol');
    const from = b.output.length;
    b.send(`/click ${id} once`);
    await b.waitFor(TURN_END, 120_000, from);
    assert.match(git('show', 'main:AGENTS.md'), /WEB-RULE[\s\S]*AGENT-RULE/);
    await say(b, 'other/t6', 'dev-dan', 'look');
    assert.match(last('look'), /AGENT-RULE/);
    await stop(b);
  });

  it('moving to a code platform takes the rules, notes and history along; moving back brings the new content home', async () => {
    const web = await open(dataDir);
    const there = `${forge.url}/acme/harness.git`;
    const form = { on: 'github', host: new globalThis.URL(there).host, url: there, token: SECRET };
    await web.open('guide/harness?change=1');
    const moved = await web.press('harness-save', form);
    assert.match(text(moved.body), /已将本机的 Harness 仓库搬到代码平台/);
    assert.equal(readSettings(dataDir)?.harness, there);
    assert.match(forge.git('acme/harness', ['show', 'main:AGENTS.md']), /WEB-RULE[\s\S]*AGENT-RULE/);
    assert.equal(forge.git('acme/harness', ['rev-parse', 'memory']).trim(), git('rev-parse', 'memory'));

    const b = start();
    await say(b, 'main/t7', 'pm-bob', 'learn');
    await stop(b);
    const newer = forge.git('acme/harness', ['rev-parse', 'memory']).trim();

    await web.open('guide/harness?on=local');
    const back = await web.press('harness-local');
    assert.match(text(back.body), /已将规则、技能和笔记复制到本机/);
    assert.equal(readSettings(dataDir)?.harness, URL);
    assert.equal(git('rev-parse', 'memory'), newer);

    // A repository with content can still be connected, and the copy on this machine stays as it is.
    await web.open('guide/harness?change=1');
    assert.match(text((await web.press('harness-save', form)).body), /仍保留在本机/);
    await web.open('guide/harness?on=local');
    assert.match(text((await web.press('harness-local')).body), /已使用本机原有的 Harness 仓库/);
  });
});

describe('direct mode', { timeout: 300_000 }, () => {
  it('also created with one click; a rule changed by the agent applies once pushed', async () => {
    const dir = lab.dir('dh-');
    const env = {
      ...{ HOME: lab.dir('home-'), PATH: path, ANTHROPIC_BASE_URL: lab.modelUrl, ANTHROPIC_API_KEY: 'mine' },
      ...{ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.invalid' },
      ...{ GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.invalid' },
    };
    configure(dir, { modelUrl: '', direct: {} });
    setupAccess(dir, [], ['admin add terminal:pm-bob']);
    const web = await open(dir);
    await web.open('guide/harness');
    assert.match(text((await web.press('harness-local')).body), /Harness 仓库已创建/);
    const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dir, '--as', 'pm-bob'];
    const b = lab.adopt(BrainProcess.launch(process.execPath, args, env));
    await say(b, 'main/t1', 'pm-bob', 'rule');
    await say(b, 'main/t2', 'pm-bob', 'look');
    assert.match(last('look'), /AGENT-RULE/);
    await stop(b);
  });
});
