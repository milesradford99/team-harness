import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fromJournal, troublesIn } from './log.ts';

const entry = (o: object) => JSON.stringify({ __REALTIME_TIMESTAMP: '1767000000123456', PRIORITY: '6', ...o });

it('reads the system log: time and level of each entry; content with control characters comes as a byte array and is still read', () => {
  const bytes = [...Buffer.from('\u001b[31m失败')];
  const out = [entry({ MESSAGE: '服务已启动' }), entry({ MESSAGE: bytes, PRIORITY: '3' }), entry({ MESSAGE: null })];
  assert.deepEqual(fromJournal(`${out.join('\n')}\n`), [
    { at: 1767000000123.456, level: 'info', text: '服务已启动' },
    { at: 1767000000123.456, level: 'error', text: '\u001b[31m失败' },
    { at: 1767000000123.456, level: 'info', text: '' },
  ]);
});

it('merges identical errors into one with a count, most recent first', () => {
  const at = (n: number, text: string, level: 'error' | 'warn' | 'info' = 'error') => ({ at: n, level, text });
  const lines = [at(1, '甲'), at(2, '乙', 'warn'), at(3, '甲'), at(4, '启动', 'info')];
  assert.deepEqual(troublesIn(lines), [
    { ...at(3, '甲'), times: 2 },
    { ...at(2, '乙', 'warn'), times: 1 },
  ]);
});
