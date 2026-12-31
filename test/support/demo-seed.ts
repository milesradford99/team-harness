// Fake data for trying the admin console: a team that has used it for over a month, with people, groups, repositories,
// questions, approvals and usage.
import type { DatabaseSync } from 'node:sqlite';
import { ComputerStore, certify } from '../../src/computers/index.ts';
import {
  createEgressLog,
  createSystems,
  createUsageLedger,
  feishuSystem,
  presetSystem,
  TEMPLATES,
} from '../../src/gateway/index.ts';
import { language } from '../../src/lang/index.ts';
import { AccessHistory, Grants } from '../../src/policy/index.ts';
import { SessionStore, TaskStore, threadKeyOf } from '../../src/session/index.ts';
import { DemoRecords, type Did } from './demo-records.ts';
import { schedules } from './demo-schedules.ts';
import { tools } from './demo-tools.ts';
import { say } from './demo-words.ts';

export const PEOPLE = [say`林晓`, say`周明`, say`陈可`, say`吴越`, say`许诺`, say`何田`].map(
  (n, i): [string, string] => [`on_p${i}`, n],
);
export const GROUPS = [say`订单组提问`, say`线上告警`, say`产品和测试`, say`和供应商联调`, say`周五吃什么`].map(
  (n, i) => [`oc_g${i}`, n],
);
const ASKS = [
  say`下单接口昨晚 9 点开始偶发 500，帮忙看下是哪次改动引起的`,
  say`修一下，提个 PR`,
  say`优惠券叠加的规则是怎么算的？产品同学想确认`,
  say`本周发版改了哪些接口，列个表`,
  say`order-service 的重试次数在哪配？`,
  say`给 web-shop 的结算页加一个空购物车的提示\n顺便把文案也改了`,
  say`为什么这个告警一直在响：HighLatency p99 > 2s`,
  say`把昨天的排查过程写成笔记`,
];
const MODEL = 'demo-model';
export const PRICES = { [MODEL]: { currency: language === 'en' ? 'USD' : 'CNY', input: 1, output: 4, cacheRead: 0.1 } };
const TURNS = 130;
/** The tasks with a waiting approval: writing to order-service, and running an SQL statement (actionTicket). */
const WRITE_TURN = TURNS - 1;
export const SQL_TURN = 124;
/** What they were asked, which has to match what they request. */
const WAITING = new Map([
  [WRITE_TURN, say`给 order-service 的订单列表加一个按城市筛选`],
  [SQL_TURN, say`把 11 月之前一直没付款的订单关掉`],
]);
const DAY = 24 * 60 * 60 * 1000;

/** The same "random" every time. */
function dice(seed = 7) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
}

function access(db: DatabaseSync) {
  const g = new Grants(db, 'cli:demo');
  const names = new AccessHistory(db);
  for (const [id, name] of [...PEOPLE, ...GROUPS]) names.remember(`feishu:${id}`, name as string);
  for (const [id, name] of PEOPLE) names.remember(`feishu:dm:oc_${id}`, say`与 ${name} 的私聊`);
  g.setAdmin('feishu:on_p0', true);
  const github = ['acme/order-service', 'acme/web-shop', 'acme/coupon'];
  const systems = [
    presetSystem('github', { resources: github, sensitive: ['acme/payment-core'] }),
    presetSystem('gitlab', { resources: ['data/*'], sensitive: [] }),
    feishuSystem({ appId: 'cli_demo_docs' }),
    ...(TEMPLATES.grafana ? [TEMPLATES.grafana.make({ url: 'https://grafana.corp' }, false)] : []),
  ];
  for (const s of systems) {
    createSystems(db).connect(s, 'cli:demo');
    g.register(s.name, s.resources, s.sensitive ?? []);
  }
  g.open('feishu:oc_g0');
  g.open('feishu:oc_g1');
  g.grant('feishu:on_p1', 'own', 'github/acme/order-service');
  g.grant('feishu:on_p2', 'write', 'github/acme/web-shop');
  g.grant('feishu:on_p2', 'member', 'role:backend');
  g.grant('role:backend', 'write', 'github/acme/coupon');
  g.grant('feishu:oc_g0', 'read', 'github/acme/payment-core');
}

function ticket(
  db: DatabaseSync,
  id: string,
  turn: number,
  who: number,
  status: string,
  ago: number,
  by?: [number, string],
) {
  const person = (i: number) => ({ channel: 'feishu', id: PEOPLE[i]?.[0], name: PEOPLE[i]?.[1] });
  db.prepare(
    `INSERT INTO tickets (id, kind, session_key, turn_id, commander_key, commander_json, resource, ref_json, request, status, created_at, choice, decided_by)
     VALUES (?, 'permission', 's', ?, ?, ?, 'github/acme/order-service', '{"system":"github","name":"acme/order-service"}', 'POST /repos/acme/order-service/pulls', ?, ?, ?, ?)`,
  ).run(
    id,
    turn,
    `feishu:${person(who).id}`,
    JSON.stringify(person(who)),
    status,
    Date.now() - ago,
    by?.[1] ?? null,
    by ? JSON.stringify(person(by[0])) : null,
  );
}

function turns(db: DatabaseSync, records: DemoRecords) {
  const store = new SessionStore(db);
  const log = createEgressLog(db);
  createUsageLedger(db);
  const roll = dice();
  const pick = <T>(list: T[], bias = 1) => list[Math.floor(roll() ** bias * list.length)] as T;
  const spend = db.prepare(
    `INSERT INTO model_usage (session_key, turn_id, commander, agent_id, model, served_model, path, status, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, ttfb_ms, ms, at)
     VALUES (?, ?, ?, '', '${MODEL}', '', '/v1/messages', 200, ?, ?, ?, 0, 1, 1, ?)`,
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS replies (id INTEGER PRIMARY KEY, ref TEXT, view_json TEXT NOT NULL, shown INTEGER NOT NULL DEFAULT 0)',
  );
  for (let i = 0; i < TURNS; i++) {
    const [id, name] = pick(PEOPLE, 2);
    const [other] = pick(GROUPS.slice(0, 3)) as [string];
    // The latest thread always investigates first and then fixes, as it is the first one opened to look at a session
    // record.
    const story = [TURNS - 4, TURNS - 3].indexOf(i);
    const space = story < 0 ? other : 'oc_g0';
    // One in seven is a private chat.
    const thread =
      i % 7 === 3
        ? { space: `oc_${id}`, thread: '', private: true as const }
        : { space, thread: `omt_${Math.floor(i / 2)}` };
    const key = threadKeyOf('feishu', thread);
    const any = story < 0 ? pick(ASKS) : (ASKS[story] as string);
    const ask = WAITING.get(i + 1) ?? any;
    const turn = store.enqueue(key, `om_${i}`, thread, { channel: 'feishu', id, name }, ask) as number;
    const at = Date.now() - ((TURNS - i) / TURNS) ** 1.2 * 38 * DAY - 6 * 60_000;
    const held = thread.space === 'oc_g2' && i > TURNS - 6;
    const status = story >= 0 ? 'done' : held ? 'held' : roll() < 0.06 ? 'failed' : roll() < 0.04 ? 'stopped' : 'done';
    db.prepare('UPDATE turns SET status = ?, created_at = ?, started_at = ?, ended_at = ?, error = ? WHERE id = ?').run(
      status,
      new Date(at).toISOString(),
      held ? null : new Date(at + 1000).toISOString(),
      held ? null : new Date(at + 60_000 + roll() * 240_000).toISOString(),
      status === 'failed' ? say`模型服务返回 429：额度已用完` : null,
      turn,
    );
    if (status === 'failed') {
      // The sentence for people on the card; the task list shows the same one.
      const view = { answer: '', ending: { how: 'failed', said: say`Claude 账号的每周额度已用完，12-29 14:00 恢复` } };
      db.prepare('INSERT INTO replies (id, view_json) VALUES (?, ?)').run(turn, JSON.stringify(view));
    }
    if (held) continue;
    const sessionKey = store.topic(key)?.sessionKey as string;
    store.setAgentSession(key, 'claude-code', records.turn(sessionKey, { at: at + 2000, name, ask, status }));
    const base = {
      sessionKey,
      turnId: turn,
      commander: `feishu:${id}`,
      host: 'api.github.com',
      ticket: '',
      grantedBy: '',
    };
    const repo = 'acme/order-service';
    for (let k = 0; k < 2 + roll() * 3; k++) {
      log.record({
        ...base,
        method: 'GET',
        path: `/repos/${repo}/commits`,
        verdict: 'allow',
        reason: '',
        action: `read github/${repo}`,
        credential: 'github',
      });
    }
    if (roll() < 0.12) {
      log.record({
        ...base,
        method: 'POST',
        path: `/repos/${repo}/pulls`,
        verdict: 'deny',
        reason: say`没有写 github/${repo} 的权限`,
        action: `write github/${repo}`,
        credential: '',
      });
    }
    spend.run(
      sessionKey,
      turn,
      base.commander,
      Math.round(2000 + roll() * 9e3),
      Math.round(400 + roll() * 3e3),
      Math.round(roll() * 9e4),
      new Date(at).toISOString(),
    );
  }
}

const SLOW = say`**结论**：对账任务每晚多查了一遍全部订单，数据量上来以后变慢。

- 7 月以前约 4 分钟，现在 38 分钟
- \`reconcile.ts\` 里先按天查一次，又对每个商户各查一次
- 按天查的那次结果没有被用到，可以去掉

预计能缩短到 5 分钟以内。`;

/** The group's main chat: answers one directly, then hands out a task and reports its result (D-69). */
function mainChat(db: DatabaseSync, records: DemoRecords) {
  const store = new SessionStore(db);
  const book = new TaskStore(db);
  const [id, name] = PEOPLE[1] as [string, string];
  const main = { space: 'oc_g0', thread: '' };
  const topic = { space: 'oc_g0', thread: 'omt_reconcile' };
  const [front, work] = [threadKeyOf('feishu', main), threadKeyOf('feishu', topic)];
  let at = Date.now() - 50 * 60_000;
  const add = (key: string, message: string, ask: string, t: { prompt?: string; did?: Did[]; answer: string }) => {
    const thread = key === front ? main : topic;
    const turn = store.enqueue(key, message, thread, { channel: 'feishu', id, name }, ask) as number;
    const [from, to] = [new Date(at).toISOString(), new Date(at + 9000).toISOString()];
    db.prepare("UPDATE turns SET status = 'done', created_at = ?1, started_at = ?1, ended_at = ?2 WHERE id = ?3").run(
      from,
      to,
      turn,
    );
    const session = store.topic(key)?.sessionKey as string;
    const did = t.did ?? [];
    store.setAgentSession(
      key,
      'claude-code',
      records.turn(session, { ...t, at: at - 1500, name, ask, status: 'done', did }),
    );
    at += 5 * 60_000;
    return turn;
  };
  const says = (tasks: string, ask: string) =>
    `<recent_chat>\n${say`[何田] 昨晚对账又跑到早上\n[周明] 我看看`}\n</recent_chat>\n\n<tasks>\n${tasks}\n</tasks>\n\n<message from="${name}">\n${ask}\n</message>`;
  const retries = say`order-service 的重试次数在哪配？`;
  add(front, 'om_m1', retries, {
    prompt: says('(No tasks)', retries),
    did: [
      {
        tool: 'Read',
        input: { file_path: 'projects/order-service/config/default.yaml' },
        result: '1\tpayment:\n2\t  retries: 3',
      },
    ],
    answer: say`在 \`projects/order-service/config/default.yaml\` 的 \`payment.retries\`，当前为 3 次。`,
  });
  const task = book.add(front, say`排查支付对账变慢`);
  const slow = say`支付对账最近越来越慢，查一下原因`;
  const note = say`何田提到昨晚跑到早上才结束。`;
  add(front, 'om_m2', slow, {
    prompt: says('(No tasks)', slow),
    did: [
      {
        tool: 'mcp__team__start_task',
        input: { title: say`排查支付对账变慢`, note },
        result: `Started task #${task}. It runs in the background, and you will be notified of questions and results.`,
      },
    ],
    answer: say`我去查对账任务最近的耗时和改动，有结论后在这里告诉你。`,
  });
  const done = add(work, `task:${task}`, slow, {
    prompt: `(Team Harness) The following comes from the main chat and other tasks. It helps you understand the command and is not a command itself:\n\n<note from="front desk agent">\n${note}\n</note>\n\n${slow}`,
    answer: SLOW,
  });
  book.open(task, work, 'om_line');
  book.show(task, say`已完成`);
  const line = say`<task id="${task}" title="排查支付对账变慢" owner="${name}" status="已完成" rounds="1" />`;
  add(front, `ended:${done}`, slow, {
    prompt: `<tasks>\n${line}\n</tasks>\n\n<task_update>\nTask #${task} "${say`排查支付对账变慢`}", requested by ${name}.\nThe requester's own words: ${slow}\nStatus: ${say`已完成`}\nThe task's answer:\n${SLOW}\n</task_update>`,
    answer: say`查到了：对账任务每晚多查了一遍全部订单，从 4 分钟涨到 38 分钟。去掉没有用到的那次查询，预计能缩短到 5 分钟以内。\n\n需要我直接修改并提交 PR 吗？`,
  });
}

/** Two paired computers, one connected now. */
function computers(db: DatabaseSync) {
  const store = new ComputerStore(db);
  const all = [
    [1, say`周明的 MacBook Pro`, 'macOS 15.6', Date.now()],
    [2, 'CHENKE-PC', 'Windows 11', 0],
  ] as const;
  for (const [i, name, system, seen] of all) {
    const [id, who] = PEOPLE[i] as [string, string];
    store.permit(`feishu:${id}`, who, 'allowed', `feishu:${PEOPLE[0]?.[0]}`);
    const c = store.add({ channel: 'feishu', id, name: who }, { name, system, cert: certify(name).cert });
    // No real computer reports in during the demo, so it is written as always connected.
    if (seen) store.seen(c.id, seen + 24 * 3600_000);
  }
}

export function seed(db: DatabaseSync, dataDir: string) {
  access(db);
  const records = new DemoRecords(dataDir);
  turns(db, records);
  mainChat(db, records);
  ticket(db, 'K7WM3Q', WRITE_TURN, 3, 'waiting', 9e5);
  ticket(db, 'A2BC4D', 80, 2, 'approved', 6e8, [0, 'once']);
  ticket(db, 'Z9YX8W', 60, 4, 'rejected', 9e8, [1, 'reject']);
  schedules(db, PEOPLE, ['oc_g0', 'oc_g1'], 'oc_g1');
  tools(db, dataDir, TURNS);
  computers(db);
}
