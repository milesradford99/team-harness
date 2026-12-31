// Once the tools that come with an account are turned off, changing another setting must not quietly turn them back on
// (D-119).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { type Bot, parseSettings } from '../../../config/index.ts';
import { accountTools } from './account-tools.ts';
import { keptDirect, withLogin } from './bot-run.ts';

const bot = (settings: object) => ({ settings }) as Pick<Bot, 'settings'>;

it('they stay off after changing the agent or the account; a bot that never turned them off gets no extra setting', () => {
  const off = { direct: { account: 'a', env: ['X'], accountTools: false } };
  assert.deepEqual(keptDirect(bot(off)), { env: ['X'], accountTools: false });
  assert.deepEqual(withLogin(off, 'claude-code', 'b').direct, { account: 'b', env: ['X'], accountTools: false });
  assert.deepEqual(keptDirect(bot({ direct: { dir: '/x', account: 'a' } })), { dir: '/x' });
});

it('only the direct Claude Code has this switch, and it is on by default', () => {
  assert.equal(accountTools(bot({ direct: {} })), '开');
  assert.equal(accountTools(bot({ agent: 'claude-code', direct: { accountTools: false } })), '关');
  assert.equal(accountTools(bot({ agent: 'pi', direct: {} })), undefined);
  assert.equal(accountTools(bot({ model: { account: 'k', name: 'm' } })), undefined);
});

it('the configuration accepts only true or false, and true is the same as leaving it out', () => {
  const read = (accountTools: unknown) => parseSettings({ channel: 'terminal', direct: { accountTools } }).direct;
  assert.deepEqual(read(false), { accountTools: false });
  assert.deepEqual(read(true), {});
  assert.throws(() => read('no'), /direct\.accountTools 应为 true 或 false/);
});
