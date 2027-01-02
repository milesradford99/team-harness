// Problems of the service in the demo (D-136): a log, tool calls that did not work, an admin who agreed to the
// analysis, and a bug report. There is no real service, so nothing is analyzed.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProblemReports, type State, WatchedProblems } from '../../src/brain/index.ts';
import { ToolErrors } from '../../src/session/index.ts';
import { ToolStore } from '../../src/tools/index.ts';
import { say } from './demo-words.ts';

const HOUR = 3600_000;

/** dir: where the fake journalctl reads the log (fake-systemd.ts). */
export function demoProblems(state: State, dir: string, who: string) {
  const { db } = state;
  const line = say`[会话] 无法更新卡片 reply:954：PUT /open-apis/cardkit/v1/cards/7725426257760242616：sequence number compare failed`;
  const sync = say`[管理] 无法同步 Harness 仓库：fatal: unable to access 'https://github.com/acme/team-harness/': handshake failed`;
  const start = say`服务已启动`;
  writeFileSync(
    join(dir, 'log'),
    [`<6>${start}`, `<3>${line}`, `<4>${sync}`, `<3>${line}`, `<3>${line}`, ''].join('\n'),
  );
  const turns = db.prepare("SELECT id FROM turns WHERE status = 'done' ORDER BY id DESC LIMIT 6").all();
  const [first = 1, second = 1] = turns.map((t) => Number(t.id));
  const call = (tool: string, action: string, reason: string) =>
    new ToolStore(db).record({
      ...{ sessionKey: 's', turnId: first, commander: who, tool, action, resource: `tools/${tool}`, access: 'read' },
      ...{ params: {}, outcome: 'failed', reason, ms: 800, bytes: 0, keys: '', grantedBy: '', ticket: '' },
    });
  for (let i = 0; i < 4; i++) call('orders-db', 'query', say`连接超时：10.0.3.12:3306 在 5 秒内没有响应`);
  const errors = new ToolErrors(db);
  for (let i = 0; i < 23; i++) errors.add(i % 2 ? first : second, 'Bash', '');
  errors.add(second, 'mcp__team__wait', say`没有成功：这个合并请求已经由另一个任务关注。`);

  const watched = new WatchedProblems(db);
  watched.ask({ who });
  const handed = { [`log:${line.replace(/\d+/g, '#')}`]: 3 };
  const at = new Date().setHours(9, 0, 0, 0);
  const task = Number(db.prepare('SELECT max(id) AS id FROM tasks WHERE thread_key IS NOT NULL').get()?.id);
  watched.set({ state: 'on', handed, last: { at: at > Date.now() ? at - 24 * HOUR : at, kinds: 2, task } });
  new ProblemReports(state).keep(
    say`卡片偶尔停止更新：sequence number compare failed`,
    say`### 现象\n\n近 7 天出现 5 次，任务正常完成，但卡片停留在“进行中”。\n\n### 可能的原因\n\n同一张卡片的两次更新同时发出，序号倒退。见 src/channels/ 中发送更新的部分。`,
  );
}
