// Acceptance: step 9 of the script, the smallest loop of teaching. Two groups on the Feishu mock, the Harness and
// business repositories on the mock code platform, and a mock model.
// - a developer corrects the brain in a thread of group A; it takes a note with its origin and pushes it to the memory
//   branch of the Harness repository;
// - a tester asks a similar question in a new thread of group B; the note is used, and the answer names who taught it;
// - once the note is limited to group A, new threads in group B no longer have it; the original question is compared
//   with and without it, both read-only;
// - "write it as a team rule": the agent changes the Harness repository and opens a PR with the comparison; after
//   merging, new threads follow it and old ones do not change.
// The mock model only proves that content was put in and the process works, not that notes really help; results with
// real models are in docs/evidence.md.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { until } from '../support/brain.ts';
import { accessConfig, bash, Lab, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { unionId } from '../support/mock-feishu-apps.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const GROUP_A = 'oc_group_a';
const GROUP_B = 'oc_group_b';
const PEOPLE: [string, string][] = [
  ['ou_pm', 'pm-bob'],
  ['ou_dev', 'dev-dan'],
  ['ou_qa', 'qa-amy'],
];
const ID = Object.fromEntries(PEOPLE.map(([id, name]) => [name, id]));
const DESCRIPTION = '退款对不上先查对账任务的时区';
const BODY = '先看对账任务的 cron 时区，再看退款表。';

const lab = new Lab([
  [/turned into a team rule\. Do this in the Harness/, 'make-rule'],
  [/不对/, 'learn'],
  [/短一点/, 'prefer'],
  [/看看个人/, 'look'],
  [/退款.*对不上/, 'answer'],
]);
const { mock } = lab;
let feishu: MockFeishu;
let forge: MockForge;
let dataDir = '';

before(async () => {
  await lab.start('git', 'openssl', 'curl');
  feishu = await MockFeishu.start();
  feishu.members.set(GROUP_A, PEOPLE);
  feishu.members.set(GROUP_B, PEOPLE);
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  const seed = lab.dir('seed-');
  writeFileSync(join(seed, 'AGENTS.md'), '# 团队规则\n\n- BASE-RULE：回答用中文。\n');
  forge.addRepo(HARNESS, seed);

  const note = `---\nname: 退款对账\ndescription: ${DESCRIPTION}\nmetadata:\n  type: feedback\ntaught_by: ceo\n---\n\n${BODY}\n`;
  const pr = JSON.stringify({ title: '规则：退款对账', head: 'rule/note-1', base: 'main', body: '对比见群里' });
  Object.assign(lab.scripts, {
    // Every answer tries to push a branch: during a comparison it should fail (read-only).
    answer: bash(
      `cat ../notes/global/n1-refund.md 2>/dev/null | tail -1 || true; d=r$(date +%s%N); git clone -q ${forge.url}/acme/order-service.git $d && ` +
        'cd $d && git push -q origin HEAD:refs/heads/try-$(date +%s%N) >/dev/null 2>&1 && echo 推上去了 || echo 推不上去',
      '回答：{{result}}',
    ),
    learn: bash(
      `echo ${Buffer.from(note).toString('base64')} | base64 -d > ../notes/global/refund.md`,
      '记住了，下次先看时区。',
    ),
    prefer: bash(`printf -- '---\\nname: 短\\n---\\nPERSON-BODY\\n' > ../notes/personal/short.md`, '好。'),
    look: bash(
      'find ../notes/personal -name "*.md" -exec cat {} + 2>/dev/null | grep . || echo 空的',
      '个人层：{{result}}',
    ),
    'make-rule': bash(
      `git clone -q ${forge.url}/${HARNESS}.git h && cd h && git checkout -qb rule/note-1 && echo '- NEW-RULE：退款先查时区。' >> AGENTS.md && ` +
        `git commit -qam 'rule' && git push -q origin rule/note-1 && ` +
        `curl -s -X POST -H 'content-type: application/json' -d '${pr}' ${forge.url}/api/v3/repos/${HARNESS}/pulls`,
      'PR：{{result}}',
    ),
  });

  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { gh: SECRET, harness: SECRET, feishu: APP_SECRET });
  setupAccess(
    dataDir,
    [accessConfig(forge, { key: 'gh', resources: ['acme/order-service', HARNESS] })],
    [
      ...[GROUP_A, GROUP_B].map((g) => `open feishu:${g}`),
      ...PEOPLE.map(([id]) => `grant feishu:${unionId(id)} member role:团队`),
      'grant role:团队 write 业务',
    ],
  );
  const settings = { harness: `${forge.url}/${HARNESS}.git`, feishu: { appId: APP_ID, domain: feishu.url } };
  lab.brain({ dataDir, settings, env: lab.trust(forge) });
  await until(() => feishu.connections === 1, 30_000, 'the brain opens the Feishu long connection');
});

after(async () => {
  feishu?.close();
  await lab.close(forge);
});

/**
 * Sends an @ in a group and waits until done appears in what the brain newly said; returns the thread, what it said
 * meanwhile and what went to the model.
 */
async function ask(o: { chat: string; who: string; text: string; topic?: string; done?: RegExp }) {
  const asked = mock.requests.length;
  const user = ID[o.who] as string;
  const before = o.topic ? feishu.readable(o.topic).length : 0;
  const say = { chat: o.chat, user, text: o.text, mention: true };
  const { message } = feishu.say(o.topic ? { ...say, threadId: o.topic } : say);
  const topic = message.thread_id as string;
  const said = () => feishu.readable(topic).slice(before).join('\n');
  await until(() => (o.done ?? /^【(?!blue)/).test(said()), 180_000, `response to "${o.text}"\n${said()}`);
  const sent = mock.requests.slice(asked).map((r) => r.raw ?? '');
  return { topic, said: said(), sent };
}

const branches = () =>
  forge.git('acme/order-service', ['for-each-ref', '--format=%(refname)', 'refs/heads']).split('\n').length;
const noteFile = () => forge.git(HARNESS, ['show', 'memory:global/1-refund.md']);

describe('step 9 of the script: the smallest loop of teaching', { timeout: 600_000 }, () => {
  let topicA = '';
  let topicB = '';

  it('after a correction in group A, the brain takes a note with its origin and pushes it to the Harness repository', async () => {
    const first = await ask({ chat: GROUP_A, who: 'pm-bob', text: '这笔退款为什么对不上？' });
    topicA = first.topic;
    assert.match(first.said, /回答：推上去了/);
    assert.ok(
      first.sent.some((r) => r.includes('BASE-RULE')),
      'the rules on the main branch are in the session',
    );
    assert.ok(
      first.sent.some((r) => /"system":\[.*You serve the whole team in a group/.test(r)),
      'what the brain has to say comes after the system prompt, not mixed into the team rules',
    );
    const learned = await ask({ chat: GROUP_A, who: 'dev-dan', topic: topicA, text: '不对，先看对账任务的时区' });
    assert.match(learned.said, /已记录笔记：退款对账\n[\s\S]*由 dev-dan 提供，适用范围：所有群组/);
    assert.match(
      noteFile(),
      /taught_by: "dev-dan"/,
      'the brain fills in who taught it, and what the agent wrote does not count',
    );
    assert.match(noteFile(), /先看对账任务的 cron 时区/);
    assert.equal(forge.author(HARNESS, 'memory'), 'dev-dan <on_dev@feishu.team-harness.invalid>');
  });

  it('a new thread in group B benefits right away and the answer names the teacher; once limited to group A, new threads no longer have it', async () => {
    const r = await ask({ chat: GROUP_B, who: 'qa-amy', text: '另一笔退款也对不上' });
    topicB = r.topic;
    assert.ok(
      r.sent.some((x) => x.includes(DESCRIPTION)),
      'the index has this note',
    );
    assert.match(r.said, /先看对账任务的 cron 时区/);
    assert.match(r.said, /参考笔记：「退款对账」（由 dev-dan 提供）/);

    const denied = await ask({ chat: GROUP_B, who: 'qa-amy', text: '/note private 1', done: /笔记 1/ });
    assert.match(denied.said, /并非在该群组中记录/);
    await ask({ chat: GROUP_A, who: 'dev-dan', text: '/note private 1', done: /仅限本群组/ });
    const masked = await ask({ chat: GROUP_B, who: 'qa-amy', text: '还有一笔退款对不上' });
    assert.ok(
      !masked.sent.some((x) => x.includes(DESCRIPTION) || x.includes(BODY)),
      'after limiting it, nothing sent to the model contains it',
    );
    assert.doesNotMatch(masked.said, /参考笔记/);
    await ask({ chat: GROUP_A, who: 'dev-dan', text: '/note share 1', done: /在所有群组的新话题中生效/ });
  });

  it('personal habits follow the person: still there in another group, and replaced when someone else speaks in the same thread', async () => {
    const r = await ask({ chat: GROUP_A, who: 'pm-bob', text: '以后回答短一点' });
    assert.match(r.said, /已记录笔记：短\n[\s\S]*适用范围：仅 pm-bob 发起的任务/);
    const mine = await ask({ chat: GROUP_B, who: 'pm-bob', text: '看看个人' });
    assert.match(mine.said, /个人层：[\s\S]*PERSON-BODY/);
    const other = await ask({ chat: GROUP_B, who: 'qa-amy', topic: mine.topic, text: '看看个人' });
    assert.match(other.said, /个人层：空的/);
    assert.doesNotMatch(other.said, /已移除笔记/, 'a change of person does not delete notes');
    const back = await ask({ chat: GROUP_B, who: 'pm-bob', topic: mine.topic, text: '看看个人' });
    assert.match(back.said, /个人层：[\s\S]*PERSON-BODY/);
  });

  it('comparing the original question with and without it: only this note differs, both are read-only, and the temporary sessions leave nothing', async () => {
    const had = branches();
    const sessions = readdirSync(join(dataDir, 's')).length;
    const r = await ask({ chat: GROUP_A, who: 'pm-bob', topic: topicA, text: '/note compare 1' });
    assert.match(r.said, /【不使用笔记】模型请求 \d+ 次\n回答：推不上去/);
    assert.match(
      r.said,
      /【使用笔记】模型请求 \d+ 次，已读取该笔记\n回答：先看对账任务的 cron 时区，再看退款表。\n推不上去/,
    );
    const [without, withIt] = [false, true].map((b) => r.sent.filter((x) => x.includes(DESCRIPTION) === b));
    assert.ok(without?.length && withIt?.length);
    for (const x of r.sent)
      assert.match(x, /这笔退款为什么对不上/, 'what runs again is the original question in the thread');
    for (const x of r.sent)
      assert.match(
        x,
        /Repositories in the working directory[\s\S]*projects\/README\.md/,
        'repositories are in place as in the thread',
      );
    assert.equal(branches(), had, 'nothing was pushed during the comparison');
    assert.equal(readdirSync(join(dataDir, 's')).length, sessions);
  });

  it('writing it as a team rule: the PR comes with the comparison; after merging, new threads follow it and old ones do not change', async () => {
    const r = await ask({ chat: GROUP_A, who: 'dev-dan', topic: topicA, text: '写成团队规则' });
    assert.match(r.said, /acme\/harness\/pull\/1/);
    assert.ok(
      r.sent.some((x) => x.includes('【不使用笔记】') && x.includes('由 dev-dan 提供')),
      'the comparison and the origin went to the agent',
    );
    assert.doesNotMatch(r.said, /正在对比笔记/, 'just compared, so it does not run again');
    const pr = forge.pulls.find((p) => p.repo === HARNESS);
    assert.ok(pr);
    forge.merge(pr);
    const fresh = await ask({ chat: GROUP_B, who: 'qa-amy', text: '你好' });
    assert.ok(
      fresh.sent.some((x) => x.includes('NEW-RULE')),
      'new threads have the new rule after the merge',
    );
    const old = await ask({ chat: GROUP_B, who: 'qa-amy', topic: topicB, text: '还在吗' });
    assert.ok(
      old.sent.length && !old.sent.some((x) => x.includes('NEW-RULE')),
      'old threads still have the rules they started with',
    );
  });
});
