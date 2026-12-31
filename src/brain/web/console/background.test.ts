// D-102, the Background jobs page: combining what was registered with what systemd says, and wording the status.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { PastJob } from '../../../session/index.ts';
import { stateOf } from './background.ts';

const NOW = Date.now();
const job = { key: 'k', name: '预览', command: 'make', dir: '/w' };
const run: PastJob = {
  ...{ id: 1, turnId: 1, threadKey: 't', kind: 'run', job, follow: false, movedAt: NOW, next: '' },
  ...{ createdAt: NOW - 60_000, until: NOW + 60_000 },
};
const serve: PastJob = { ...run, kind: 'serve', job: { ...job, port: 80 } };
const ready: PastJob = { ...serve, job: { ...job, port: 80, url: 'http://127.0.0.1:80' } };
const ended = (how: 'woken' | 'done' | 'cancelled' | 'dropped', said: string) => ({
  ...run,
  ended: { how, at: NOW, said },
});

it('background job status: unknown is not stopped, no URL is not ready, and just registered is not interrupted', () => {
  const cases: [PastJob, Parameters<typeof stateOf>[1], string[]][] = [
    [run, { state: 'running' }, ['ok', '运行中']],
    [ready, { state: 'running' }, ['ok', '运行中']],
    [serve, { state: 'running' }, ['warn', '未就绪', '端口 80 尚未响应']],
    [run, new Error('cannot connect'), ['warn', '无法确认', 'cannot connect']],
    [{ ...run, createdAt: NOW - 59_999 }, { state: 'gone' }, ['warn', '正在启动']],
    [run, { state: 'gone' }, ['warn', '已退出', '后台命令「预览」因机器重启或异常中断，没有自动重新运行']],
    [
      { ...run, createdAt: NOW },
      { state: 'ended', how: 'exit', code: '2' },
      ['warn', '已退出', '后台命令「预览」异常结束（退出码 2）'],
    ],
    [ended('cancelled', '由管理员停止。'), { state: 'running' }, ['off', '已停止', '由管理员停止']],
    [ended('woken', '已完成'), undefined, ['off', '已结束', '已完成']],
    [ended('done', '退出码 0'), undefined, ['off', '已结束', '退出码 0']],
    [ended('dropped', '没有这个目录'), undefined, ['bad', '启动失败', '没有这个目录']],
  ];
  for (const [j, seen, want] of cases) assert.deepEqual(stateOf(j, seen, NOW), want);
});
