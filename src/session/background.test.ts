// D-102: the sentence that tells people and the agent how a background job ended.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { endText } from './background-text.ts';

it('how a background job ended: success, failure, signal, time limit and interruption are each worded separately', () => {
  const job = { key: 'k', name: '导入', command: 'make', dir: '/w' };
  const later = Date.now() + 60_000;
  const run = { kind: 'run', job, until: later } as const;
  const serve = { kind: 'serve', job, until: later } as const;
  const cases: [Parameters<typeof endText>[0], Parameters<typeof endText>[1], string][] = [
    [run, { state: 'ended', how: 'exit', code: '0' }, '后台命令「导入」已完成'],
    [run, { state: 'ended', how: 'exit', code: '2' }, '后台命令「导入」异常结束（退出码 2）'],
    [run, { state: 'ended', how: 'signal', code: 'KILL' }, '后台命令「导入」异常结束（信号 KILL）'],
    [run, { state: 'ended', how: 'signal', code: '0' }, '后台命令「导入」异常结束（信号 0）'],
    [run, { state: 'ended', how: 'timeout' }, '后台命令「导入」已到最长运行时间，已停止'],
    [run, { state: 'gone' }, '后台命令「导入」因机器重启或异常中断，没有自动重新运行'],
    [serve, { state: 'ended', how: 'exit', code: '0' }, '后台服务「导入」已停止运行（退出码 0）'],
    // After the time limit: a command that just finished by itself is reported as such; a service exits only because it
    // was started again and found it had expired, so its exit code means nothing.
    [{ ...run, until: 1 }, { state: 'ended', how: 'exit', code: '0' }, '后台命令「导入」已完成'],
    [{ ...run, until: 1 }, { state: 'gone' }, '后台命令「导入」已到最长运行时间，已停止'],
    [{ ...serve, until: 1 }, { state: 'ended', how: 'exit', code: '0' }, '后台服务「导入」已到最长运行时间，已停止'],
  ];
  for (const [w, s, said] of cases) assert.equal(endText(w, s), said);
});
