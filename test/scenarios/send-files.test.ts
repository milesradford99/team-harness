// Scenario (D-74): files the agent places in out/ are sent to the Feishu thread after the task succeeds.
// - images are sent as images, or as files when Feishu does not accept them; unchanged ones are not sent again, changed
//   ones are.
// - INV-01: a link to the brain's data is neither read nor sent; folders and empty files get a reason, once.
// - a failed turn sends nothing and leaves it to the next success; without permission it says what is missing, and
//   sends once that is granted.
// Feishu and the model are local mocks. Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type BrainProcess, until } from '../support/brain.ts';
import { bash, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';

const CHAT = 'oc_order_team';
const lab = new Lab();
let feishu: MockFeishu;
let dataDir = '';
let brain: BrainProcess;

const ended = () => rows(dataDir, `SELECT id FROM turns WHERE status IN ('done', 'failed')`).length;

/**
 * Says something with an @, waits for the turn to end, and returns the thread, the words on the card and the files sent
 * to the thread so far.
 */
async function ask(threadId: string | undefined, text: string) {
  const before = ended();
  const { message } = feishu.say({
    ...{ chat: CHAT, user: 'ou_dev', text, mention: true },
    ...(threadId ? { threadId } : {}),
  });
  await until(() => ended() > before, 90_000, `done: ${text}\n${brain.errors}`);
  const thread = message.thread_id as string;
  await until(() => /^【(?!blue)/.test(feishu.readable(thread).at(-1) ?? ''), 10_000, 'the card has a result');
  return { thread, card: feishu.readable(thread).at(-1) ?? '', sent: feishu.files.sent(feishu.thread(thread)) };
}

before(async () => {
  await lab.start();
  feishu = await MockFeishu.start();
  feishu.members.set(CHAT, [['ou_dev', 'dev-dan']]);
  dataDir = lab.dir('d-');
  writeSecrets(dataDir, { feishu: APP_SECRET });
  setupAccess(dataDir, [], [`open feishu:${CHAT}`]);
  Object.assign(lab.scripts, {
    report: bash('cd ../out && echo 一季度 > 报告.pdf && echo 图 > chart.png && echo tmp > .cache'),
    change: bash('echo 二季度 > ../out/报告.pdf'),
    odd: bash(`cd ../out && ln -s ${dataDir}/secrets.json a.json && mkdir d && touch e.txt && echo ok > f.txt`),
    broken: [...bash('echo 半截 > ../out/half.csv').slice(0, 1), { fail: 400 }],
    many: bash('for i in $(seq 10 21); do echo $i > ../out/$i.txt; done'),
  });
  brain = lab.brain({
    dataDir,
    settings: {
      feishu: { appId: APP_ID, domain: feishu.url },
    },
  });
  await until(() => feishu.connections === 1, 30_000, 'connected to Feishu');
});

after(async () => {
  feishu?.close();
  await lab.close();
});

describe('sending files back to the thread', { timeout: 300_000 }, () => {
  let topic = '';

  it('sent to the thread after success: images are shown directly and the rest are files; the agent knows where to put them', async () => {
    const { thread, sent } = await ask(undefined, 'SCRIPT:report 出一份报告');
    topic = thread;
    assert.deepEqual(sent, [
      { type: 'image', name: '', data: '图\n' },
      { type: 'file', name: '报告.pdf', data: '一季度\n' },
    ]);
    assert.match(
      lab.mock.requests.find((r) => r.raw?.includes('出一份报告'))?.raw ?? '',
      /put them in the `out` folder next to the working directory \(`\.\.\/out` from there\)\./,
    );
  });

  it('unchanged ones are not sent again, and changed ones are', async () => {
    assert.equal((await ask(topic, '谢谢')).sent.length, 2);
    const { sent } = await ask(topic, 'SCRIPT:change 改成二季度');
    assert.deepEqual(sent.slice(2), [{ type: 'file', name: '报告.pdf', data: '二季度\n' }]);
  });

  it("INV-01: a link to the brain's data is not sent; folders and empty files get a reason, once", async () => {
    const { thread, card, sent } = await ask(undefined, 'SCRIPT:odd');
    assert.deepEqual(
      sent.map((f) => f.name),
      ['f.txt'],
    );
    assert.match(card, /文件“a\.json”未发送：不是普通文件/);
    assert.match(card, /文件“d”未发送：文件夹需要先打包/);
    assert.match(card, /文件“e\.txt”未发送：文件是空的/);
    assert.doesNotMatch((await ask(thread, '好的')).card, /未发送/);
  });

  it('a failed turn sends nothing, and the next success does', async () => {
    const failed = await ask(undefined, 'SCRIPT:broken');
    assert.match(failed.card, /^【red】/);
    assert.deepEqual(failed.sent, []);
    assert.deepEqual((await ask(failed.thread, '再来')).sent, [{ type: 'file', name: 'half.csv', data: '半截\n' }]);
  });

  it('sends at most 10 at a time, and the rest next time', async () => {
    const { thread, card, sent } = await ask(undefined, 'SCRIPT:many');
    assert.equal(sent.length, 10);
    assert.match(card, /每次最多发送 10 个文件，其余将在下次任务完成后发送/);
    assert.equal((await ask(thread, '继续')).sent.length, 12);
  });

  it('an image Feishu does not accept is sent as a file; without permission it says what is missing, and sends once that is granted', async () => {
    feishu.files.refuse.set('image', 234011);
    assert.equal((await ask(undefined, 'SCRIPT:report')).sent[0]?.name, 'chart.png');
    feishu.files.refuse.set('image', 99991672).set('file', 99991672);
    const { thread, card, sent } = await ask(undefined, 'SCRIPT:report');
    assert.deepEqual(sent, []);
    assert.match(card, /^【green】/);
    assert.match(card, /文件“报告\.pdf”未能发送：飞书应用缺少权限 im:resource，请联系管理员添加/);
    feishu.files.refuse.clear();
    assert.equal((await ask(thread, '再发')).sent.length, 2);
  });
});
