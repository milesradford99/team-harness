// D-128: reading group announcements from Feishu, against the mock on this machine: both formats, when the content is
// fetched, which bot reads, and what happens when it cannot be read.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { APP_ID, APP_SECRET, MockFeishu } from '../../test/support/mock-feishu.ts';
import { run } from '../../test/support/mock-feishu-announcements.ts';
import { createFeishuBots } from './feishu-bots.ts';

const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '助手' };

async function office() {
  const mock = await MockFeishu.start();
  mock.addApp(HELPER);
  mock.members.set('oc_one', [['ou_qa', 'qa-amy']]);
  mock.members.set('oc_two', [['ou_qa', 'qa-amy']]);
  const logged: string[] = [];
  const log = (m: string) => void logged.push(m);
  const shared = { domain: mock.url, log, tuning: { timeoutMs: 1000, backoffMs: 1, retries: 1 } };
  const adapter = createFeishuBots({
    first: { ...shared, appId: APP_ID, appSecret: APP_SECRET },
    others: [{ ...shared, appId: HELPER.id, appSecret: HELPER.secret, name: () => HELPER.name }],
  });
  await adapter.start({ message: () => {}, click: () => ({ ok: false, text: '' }) });
  const close = async () => {
    await adapter.stop();
    mock.close();
  };
  const fetched = () => mock.apiCalls.filter((c) => c.endsWith('/announcement/blocks')).length;
  return { mock, adapter, logged, fetched, close };
}

it('reads both formats, all pages and the names in them; each group has its own; content is only fetched after an edit', async () => {
  const { mock, adapter, fetched, close } = await office();
  const { announcements } = mock;
  try {
    assert.equal(await adapter.announcement('oc_one'), '', 'nothing was ever written');
    announcements.pageSize = 2;
    const person = { mention_user: { user_id: 'ou_qa' } };
    announcements.set('oc_one', [{ heading2: run('发布') }, { bullet: run('找 ', person) }, { bullet: run('再发版') }]);
    const paragraph = { elements: [{ type: 'textRun', textRun: { text: '二组的约定' } }] };
    announcements.set('oc_two', JSON.stringify({ body: { blocks: [{ type: 'paragraph', paragraph }] } }));
    const before = fetched();
    assert.equal(await adapter.announcement('oc_one'), '## 发布\n\n- 找 @qa-amy\n- 再发版');
    assert.equal(fetched() - before, 2);
    assert.equal(await adapter.announcement('oc_two'), '二组的约定');
    assert.equal(await adapter.announcement('oc_one'), '## 发布\n\n- 找 @qa-amy\n- 再发版');
    assert.equal(fetched() - before, 2, 'unchanged, so the content is not fetched again');
    announcements.set('oc_one', [{ text: run('改了') }]);
    assert.equal(await adapter.announcement('oc_one'), '改了');
    announcements.set('oc_one', []);
    assert.equal(await adapter.announcement('oc_one'), '', 'cleared');
  } finally {
    await close();
  }
});

it('the bot that answers reads; without the permission or on an error it is unknown, not empty, logged once, and read again once it works', async () => {
  const { mock, adapter, logged, close } = await office();
  const said = () => logged.filter((m) => m.includes('群公告'));
  try {
    mock.announcements.set('oc_one', [{ text: run('周五不发版') }]);
    mock.announcements.denied.add(HELPER.id);
    assert.equal(await adapter.announcement('oc_one'), '周五不发版');
    assert.equal(await adapter.announcement('oc_one', HELPER.id), undefined);
    assert.equal(await adapter.announcement('oc_one', HELPER.id), undefined);
    assert.equal(said().length, 1);
    assert.match(said()[0] ?? '', /缺少权限 im:chat\.announcement:read/);
    mock.announcements.denied.clear();
    assert.equal(await adapter.announcement('oc_one', HELPER.id), '周五不发版');
    mock.fail('GET /announcement', 'status500', 'status500');
    assert.equal(await adapter.announcement('oc_one'), undefined);
    assert.doesNotMatch(said()[1] ?? '缺少权限', /缺少权限/, 'another error is logged as what it is');
    assert.equal(await adapter.announcement('oc_one'), '周五不发版');
  } finally {
    await close();
  }
});
