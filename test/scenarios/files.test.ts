// Scenario (D-74): the agent can open images and files from a Feishu thread in the sandbox, and they are deleted when
// they expire.
// - a screenshot and a log sent before the @ both come along, and so does an image in the @ message itself; one that
//   cannot be fetched is explained, and the task runs as usual.
// - INV-06: other threads cannot see them, and the attachment directory is read-only in the sandbox.
// - they are deleted after 7 days without a new task in the thread, and the agent is told once when the conversation
//   goes on.
// Feishu and the model are local mocks. Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { type BrainProcess, until } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';

const CHAT = 'oc_order_team';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const LOG = Buffer.from('ERROR 第二页少一条\n');
const UNSEEN = /当前模型不支持图片，智能体无法查看图片内容/g;
const lab = new Lab();
let feishu: MockFeishu;
let dataDir = '';
let brain: BrainProcess;

async function start(images: boolean) {
  await lab.killBrains();
  await until(() => feishu.connections === 0, 10_000, 'the old long connection is closed');
  const model = { account: 'model', name: 'claude-sonnet-5-5', images };
  brain = lab.brain({ dataDir, settings: { model, feishu: { appId: APP_ID, domain: feishu.url } } });
  await until(() => feishu.connections === 1, 30_000, 'connected to Feishu');
}

const done = () => rows(dataDir, `SELECT id FROM turns WHERE status = 'done'`).length;

/** Says something with an @, waits for the turn to finish and returns what the thread looks like now. */
async function ask(threadId: string | undefined, text: string, image?: Buffer) {
  const before = done();
  const { message } = feishu.say({
    ...{ chat: CHAT, user: 'ou_dev', text, mention: true },
    ...(threadId ? { threadId } : {}),
    ...(image ? { image } : {}),
  });
  await until(() => done() > before, 90_000, `done: ${text}\n${brain.errors}`);
  const thread = message.thread_id as string;
  await until(() => /^【(?!blue)/.test(feishu.readable(thread).at(-1) ?? ''), 10_000, 'the card has a result');
  return { thread, said: feishu.readable(thread).join('\n') };
}

const prompt = () => lab.mock.requests.findLast((r) => r.raw?.includes('Attachment: /'))?.raw ?? '';
const forwardPrompt = () => lab.mock.requests.findLast((r) => r.raw?.includes('怎么回事'))?.raw ?? '';
const paths = () => [...prompt().matchAll(/Attachment: (\/[^\\"(]+?)(?= \(|\\|")/g)].map((m) => m[1] as string);
const inbox = (path: string) => join(path, '..');

before(async () => {
  await lab.start();
  feishu = await MockFeishu.start();
  feishu.members.set(CHAT, [
    ['ou_qa', 'qa-amy'],
    ['ou_dev', 'dev-dan'],
  ]);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { feishu: APP_SECRET });
  setupAccess(dataDir, [], [`open feishu:${CHAT}`]);
  Object.assign(lab.scripts, {
    look: bash('cd ../in && ls && cat *app.log; echo x > new 2>&1 || echo 写不了'),
    peek: bash(`cat ${dataDir}/s/*/in/*app.log 2>&1; ls ../in | wc -l`),
  });
  await start(true);
});

after(async () => {
  feishu?.close();
  await lab.close();
});

describe('attachments in a thread', { timeout: 300_000 }, () => {
  let topic = '';

  it('a screenshot and a log, then an @: both are placed in the session directory and the agent can read them; the directory is read-only in the sandbox', async () => {
    const root = feishu.say({ chat: CHAT, user: 'ou_qa', text: '订单列表少一条' }).message;
    topic = root.thread_id as string;
    const more = { chat: CHAT, user: 'ou_qa', threadId: topic, text: '' };
    feishu.say({ ...more, image: PNG });
    feishu.say({ ...more, file: { name: '../../线上 app.log', data: LOG } });
    const { said } = await ask(topic, 'SCRIPT:look 看看为什么');
    assert.match(prompt(), /\[qa-amy\] \[图片\]\\nAttachment: \/[^\\]+\/in\/[0-9a-f]{8}-图片\.png/);
    assert.match(prompt(), /\[qa-amy\] \[文件 [^\]]+\]\\nAttachment: \/[^\\]+\/in\/[0-9a-f]{8}-线上_app\.log/);
    assert.match(said, /ERROR 第二页少一条/);
    assert.match(said, /写不了/);
    assert.doesNotMatch(said, UNSEEN);
  });

  it('an image in the @ message itself is fetched too; ones already given are not given again; one that cannot be fetched is explained on the card, and the task finishes as usual', async () => {
    const more = { chat: CHAT, user: 'ou_qa', threadId: topic, text: '' };
    feishu.say({ ...more, file: { name: 'secret.zip', data: 234038 } });
    feishu.say({ ...more, file: { name: 'huge.bin', data: Buffer.alloc(31 * 1024 * 1024) } });
    const { said } = await ask(topic, '这张呢', PNG);
    assert.match(said, /附件“secret\.zip”未能获取：消息已设为保密，或群组已开启防泄密模式/);
    assert.match(said, /附件“huge\.bin”未能获取：超过 30 MB 的上限/);
    assert.match(said, /收到「/, 'answers as usual');
    const last = lab.mock.requests.at(-1)?.lastUserMessage ?? '';
    assert.match(last, /'s command: 这张呢\\n\[图片\]\\nAttachment: /);
    assert.doesNotMatch(last, /app\.log/, 'what was given last turn is not repeated');
    assert.ok(!readdirSync(inbox(paths()[0] as string)).some((f) => f.startsWith('.')), 'no half files are left');
  });

  it('fetches at most 20 at a time and says how many were left out', async () => {
    const root = feishu.say({ chat: CHAT, user: 'ou_qa', text: '一批日志' }).message;
    const more = { chat: CHAT, user: 'ou_qa', threadId: root.thread_id as string, text: '' };
    for (let i = 1; i <= 21; i++) feishu.say({ ...more, file: { name: `${i}.txt`, data: Buffer.from(String(i)) } });
    const { said } = await ask(root.thread_id, '都看看');
    assert.equal(paths().length, 20);
    assert.deepEqual(
      [...new Set(said.match(/附件“[^\n」]*/g))],
      ['附件“1.txt”未能获取：每次最多获取 20 个附件'],
      'the earliest one was not fetched',
    );
  });

  it('merged forwards become text with authors, not cut even when long; cards give their title and body', async () => {
    const root = feishu.say({ chat: CHAT, user: 'ou_qa', text: '看下面这段' }).message;
    const more = { chat: CHAT, user: 'ou_qa', threadId: root.thread_id as string, text: '' };
    const forward = { type: 'merge_forward', content: { content: 'Merged and Forwarded Message' } };
    const { message_id: id } = feishu.say({ ...more, raw: forward }).message;
    const inner = (n: string, upper: string, user: string, type: string, content: object) => ({
      message_id: n,
      upper_message_id: upper,
      msg_type: type,
      create_time: '1',
      sender: { id: user, id_type: 'open_id', sender_type: 'user' },
      body: { content: JSON.stringify(content) },
    });
    feishu.forwards.set(id, [
      inner('om_a', id, 'ou_dev', 'text', { text: `日志：${'x'.repeat(3000)}完` }),
      inner('om_b', id, 'ou_far', 'image', { image_key: 'img_x' }),
      inner('om_c', id, 'ou_qa', 'merge_forward', {}),
      inner('om_d', 'om_c', 'ou_qa', 'text', { text: '更里面的' }),
    ]);
    const card = { title: '告警', elements: [[{ tag: 'text', text: '支付失败率 12%' }], [{ tag: 'hr' }]] };
    feishu.say({ ...more, raw: { type: 'interactive', content: card } });
    await ask(root.thread_id, '怎么回事');
    const said = JSON.parse(
      `"${/\(Team Harness\) New messages[^"]*怎么回事/.exec(forwardPrompt())?.[0] ?? ''}"`,
    ) as string;
    const [, first = '', second = ''] = /\[合并转发的消息\]\n {2}(.*)\n([\s\S]*)\n\[qa-amy\] \[卡片\]/.exec(said) ?? [];
    assert.match(first, /^dev-dan：日志：x{3000}完$/);
    assert.equal(second, '  用户：[图片]\n  qa-amy：[合并转发的消息]\n    qa-amy：更里面的');
    assert.match(said, /\[卡片\] 告警\n支付失败率 12%/);
  });

  it("INV-06: other threads cannot read this thread's attachments", async () => {
    const { said } = await ask(undefined, 'SCRIPT:peek');
    assert.doesNotMatch(said, /ERROR 第二页少一条/);
    assert.match(said, /\n0>>/, 'its own directory is empty');
  });

  it('the model does not support images: files are still placed, and the agent is told it cannot see them; the card says so only once', async () => {
    await start(false);
    const { said } = await ask(undefined, '这是什么', PNG);
    assert.match(prompt(), /图片\.png \(An image\. The current model does not support images/);
    assert.equal(said.match(UNSEEN)?.length, 1);
  });

  it('attachments are deleted after 7 days without a new task in the thread; the agent is told once when the conversation goes on', async () => {
    const dir = join(
      dataDir,
      's',
      String(rows(dataDir, `SELECT session_key FROM topics WHERE thread_key LIKE '%${topic}%'`)[0]?.session_key),
      'in',
    );
    assert.ok(readdirSync(dir).length >= 3);
    await start(true);
    assert.ok(existsSync(dir), 'not deleted before they expire');
    await lab.killBrains();
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
    const ago = new Date(Date.now() - 7.1 * 24 * 3600_000).toISOString();
    db.prepare('UPDATE turns SET created_at = ?, ended_at = ? WHERE thread_key LIKE ?').run(ago, ago, `%${topic}%`);
    db.close();
    await start(true);
    await until(() => !existsSync(dir), 10_000, 'expired attachments are deleted');
    const others = readdirSync(join(dataDir, 's')).map((s) => join(dataDir, 's', s, 'in'));
    assert.ok(
      others.some((d) => existsSync(d) && readdirSync(d).length),
      'those of other threads are still there',
    );
    await ask(topic, '接着看', PNG);
    assert.match(
      lab.mock.requests.at(-1)?.lastUserMessage ?? '',
      /Older attachments of this thread have expired[\s\S]*Attachment: /,
    );
    await ask(topic, '再看');
    assert.doesNotMatch(lab.mock.requests.at(-1)?.lastUserMessage ?? '', /have expired/);
  });
});
