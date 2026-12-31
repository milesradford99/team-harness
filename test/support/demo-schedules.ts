// Scheduled tasks for demos and page tests: one waiting for approval, one paused automatically, one moved and one in a
// private chat (D-101).
import type { DatabaseSync } from 'node:sqlite';
import type { Identity, ResourceRef } from '../../src/contracts/index.ts';
import { AccessHistory } from '../../src/policy/index.ts';
import { ScheduleStore, SessionStore, threadKeyOf } from '../../src/session/index.ts';
import { say } from './demo-words.ts';

const DAY = 24 * 3600_000;
const repo = (name: string): ResourceRef => ({ system: 'github', name });
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const morning = (days: number, hour: number) => new Date().setHours(hour, 0, 0, 0) + days * DAY;

type Outcome = ['done' | 'quiet' | 'failed' | 'skipped', string];

/** At least two people and two groups; the team group is hall. */
export function schedules(db: DatabaseSync, people: [string, string][], groups: string[], hall: string) {
  const store = new ScheduleStore(db);
  const sessions = new SessionStore(db);
  const history = new AccessHistory(db);
  for (const [id, name] of people) {
    history.remember(`feishu:${id}`, name);
    history.remember(`feishu:dm:${id}`, say`与 ${name} 的私聊`);
  }
  const who = (i: number): Identity => {
    const [id, name] = people[i] as [string, string];
    return { channel: 'feishu', id, name };
  };
  const add = (
    o: { title: string; what: string; by: number; space?: string; cron?: string; at?: string; writes?: ResourceRef[] },
    change: Partial<Parameters<ScheduleStore['set']>[1]>,
    runs: Outcome[] = [],
  ) => {
    const owner = who(o.by);
    const home = o.space ? { space: o.space, thread: '' } : { space: owner.id, thread: '', private: true as const };
    const when = o.cron ? { cron: o.cron, zone } : { at: o.at ?? '', zone };
    const spec = { version: 1, rev: 1, title: o.title, what: o.what, when, quiet: false, writes: o.writes ?? [] };
    const s = store.add({ state: 'active', owner, home, spec, fails: 0, createdAt: Date.now() - 20 * DAY });
    runs.forEach(([state, note], i) => {
      const plannedAt = morning(i - runs.length, 9);
      const main = { space: change.movedTo ?? home.space, thread: '' };
      const run = store.begin({ scheduleId: s.id, plannedAt, state, main, rev: 1, note }) as number;
      if (state === 'skipped') return;
      const topic = { space: main.space, thread: `omt_run_${run}` };
      const key = threadKeyOf('feishu', { ...main, thread: `run:${run}` });
      const turnId = sessions.enqueue(key, `schedule:${run}`, topic, owner, o.what) as number;
      const [from, to] = [plannedAt + 2000, plannedAt + 150_000 + i * 7000];
      const iso = (ms: number) => new Date(ms).toISOString();
      db.prepare('UPDATE turns SET status = ?, created_at = ?, started_at = ?, ended_at = ? WHERE id = ?').run(
        ...[state === 'failed' ? 'failed' : 'done', iso(from), iso(from), iso(to), turnId],
      );
      store.setRun(run, { turnId, topic });
      db.prepare('UPDATE schedule_runs SET started_at = ?, ended_at = ? WHERE id = ?').run(from, to, run);
    });
    return store.set(s.id, change);
  };
  const [one, two] = groups as [string, string];
  const done = (note: string): Outcome => ['done', note];
  const daily = add(
    {
      title: say`每日提交汇总`,
      what: say`汇总订单组仓库前一天的提交，按人分组，标出没有关联 issue 的提交，并更新 coupon 中的日报。`,
      ...{ by: 1, space: one, cron: '0 9 * * *', writes: [repo('acme/coupon')] },
    },
    { nextAt: morning(1, 9) },
    [
      ...[done(say`共 12 次提交`), done(say`共 7 次提交`), done(say`共 11 次提交，1 次没有关联 issue`)],
      ['skipped', say`上一次运行还没有结束`],
      ...[done(say`共 9 次提交`), done(say`共 14 次提交，2 次没有关联 issue`)],
    ],
  );
  const admin = who(0);
  const at = `job:${daily.id}.1`;
  history.remember(at, daily.spec?.title ?? '');
  db.prepare(
    `INSERT INTO relations (subject, relation, object, by, at) VALUES (?, 'writer', 'res:github/acme/coupon', ?, ?)`,
  ).run(at, `feishu:${admin.id}`, Date.now() - 20 * DAY);
  add(
    {
      title: say`依赖升级`,
      what: say`检查依赖有没有新版本，能升的提 PR。`,
      by: 2,
      space: two,
      cron: '0 10 * * 1',
      writes: [repo('acme/web-shop')],
    },
    { state: 'asking', asked: [repo('acme/web-shop')] },
  );
  const bad: Outcome = ['failed', say`访问退款系统的凭据已过期`];
  add(
    { title: say`退款对账`, what: say`核对昨天的退款和流水，列出差异。`, by: 3, cron: '30 8 * * *' },
    { state: 'paused', auto: true, fails: 3, why: say`连续 3 次运行失败。最近一次：访问退款系统的凭据已过期` },
    [done(say`没有差异`), done(say`没有差异`), done(say`差异 1 笔`), bad, bad, bad],
  );
  add(
    {
      title: say`线上错误巡检`,
      what: say`看最近一小时有没有新的错误，有就说明原因。`,
      by: 3,
      space: one,
      cron: '0 * * * *',
    },
    { nextAt: new Date().setMinutes(60, 0, 0), movedTo: hall, model: { name: 'demo-mini', effort: 'low' } },
    [done(say`新增 1 类错误`), ['quiet', ''], ['quiet', ''], done(say`支付回调超时 3 次`), ['quiet', '']],
  );
  store.setHall(hall);
  return { daily };
}
