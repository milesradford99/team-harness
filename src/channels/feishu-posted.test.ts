// D-135: which pushed messages may start a task. Replies and commands must not.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { postedOf } from './feishu-posted.ts';

const BOT = 'ou_brain';
const at = [{ key: '@_user_1', id: { open_id: BOT }, name: 'brain' }];
const event = (type: string, text: string, more: object = {}) => ({
  sender: { sender_type: type },
  message: {
    ...{ message_id: 'm', chat_id: 'g', chat_type: 'group', message_type: 'text', content: JSON.stringify({ text }) },
    ...more,
  },
});

it('top-level messages count, including the first of a topic; replies, private chats and commands do not', () => {
  const thread = { space: 'g', thread: '' };
  assert.deepEqual(postedOf(event('bot', 'up'), BOT), { id: 'm', thread, text: 'up' });
  assert.deepEqual(postedOf(event('user', 'up', { thread_id: 't' }), BOT, 'b'), {
    id: 'm',
    thread: { ...thread, bot: 'b' },
    text: 'up',
  });
  assert.equal(postedOf(event('bot', 'up', { root_id: 'r' }), BOT), undefined);
  assert.equal(postedOf(event('user', 'up', { chat_type: 'p2p' }), BOT), undefined);
  assert.equal(postedOf(event('user', '@_user_1 up', { mentions: at }), BOT), undefined);
  assert.equal(postedOf(event('bot', '@_user_1 up', { mentions: at }), BOT)?.text, 'up', 'bots give no commands');
});

it('a card comes without its text, which the event may leave out', () => {
  const card = event('bot', '', { message_type: 'interactive', content: '{}' });
  assert.ok(!('text' in (postedOf(card, BOT) as object)));
});
