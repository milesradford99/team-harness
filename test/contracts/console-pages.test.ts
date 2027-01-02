// D-64: every page of the admin console opens and is right with a lot of data: a team that has used it for over a
// month, with 130 tasks. The admin service is real but runs in the test process.
// What pages say after a real turn is in web-records.test.ts, buttons and forms are in setup-guide.test.ts, and the
// rules behind the pages are in src/brain/web/pages.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, it } from 'node:test';
import { catalog } from '../../scripts/prompts.ts';
import { startWeb, WatchedProblems } from '../../src/brain/index.ts';
import { Secrets } from '../../src/config/index.ts';
import { configure } from '../support/brain.ts';
import { DemoJobs } from '../support/demo-background.ts';
import { demoProblems } from '../support/demo-problems.ts';
import { PEOPLE, seed } from '../support/demo-seed.ts';
import { fakeSystemd } from '../support/fake-systemd.ts';
import { text } from '../support/web-client.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-console-'));
const db = new DatabaseSync(':memory:');
let web: Awaited<ReturnType<typeof startWeb>>;
let jobs: DemoJobs;
const read = async (path: string) => {
  const r = await fetch(new URL(path, web.url));
  return { status: r.status, body: await r.text() };
};

before(async () => {
  // The Status page reads the system service's log; it must not read the service really in use on this machine.
  Object.assign(process.env, fakeSystemd(dataDir));
  configure(dataDir, { modelUrl: 'http://127.0.0.1:9' });
  seed(db, dataDir);
  demoProblems({ db, dataDir, secrets: new Secrets(dataDir) }, dataDir, `feishu:${PEOPLE[0]?.[0]}`);
  jobs = new DemoJobs(db, dataDir);
  const runner = { start: () => [], stop: () => false, installed: () => true };
  web = await startWeb({ dataDir, db, secrets: new Secrets(dataDir) }, { runner, jobs, catalog: catalog() });
});
after(async () => {
  await web.close();
  db.close();
  rmSync(dataDir, { recursive: true });
});

it('every page on the left and every kind of detail page reachable from a list opens', async () => {
  const seen = new Set(['']);
  const kinds = new Set<string>();
  for (const path of seen) {
    const { status, body } = await read(path);
    assert.equal(status, 200, path);
    // "All parts" lists the source as is, which includes undefined.
    const ours = path.startsWith('prompts') ? body.replace(/<pre>[\s\S]*?<\/pre>/g, '') : body;
    assert.equal(/undefined|\[object Object\]|NaN/.exec(text(ours))?.[0], undefined, path);
    for (const [, href = ''] of body.matchAll(/href="((?!https?:|#|\.|data:|guide\/)[^"#]+)/g)) {
      const link = href.replaceAll('&amp;', '&');
      // One of each kind of detail page is enough.
      const kind = link.replace(/[/?].*$/, (rest) => rest[0] ?? '');
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      seen.add(link);
    }
  }
  for (const kind of [
    'sessions/',
    'turns/',
    'people/',
    'groups/',
    'repos/',
    'schedules/',
    'background/',
    'bots/',
    'usage',
    'keys',
  ])
    assert.ok(kinds.has(kind), `did not reach ${kind}`);
});

it('the Members page lists only the latest 20 tasks and offers "View all" when there are more, but not when there are fewer', async () => {
  let [many, few] = [0, 0];
  for (const [id] of PEOPLE) {
    const { n } = db
      .prepare("SELECT count(*) AS n FROM turns WHERE json_extract(commander_json, '$.id') = ? AND reply_id IS NULL")
      .get(id) as { n: number };
    const page = text((await read(`people/${encodeURIComponent(`feishu:${id}`)}`)).body);
    if (n > 20) {
      many++;
      assert.match(page, new RegExp(`查看全部 ${n} 个`));
    } else {
      few++;
      assert.doesNotMatch(page, /查看全部/);
    }
  }
  assert.ok(many && few, 'both must be present');
});

it('when several people spoke in a thread, all requesters are listed with separators', async () => {
  const { key, ids } = db
    .prepare(
      `SELECT t.session_key AS key, json_group_array(DISTINCT json_extract(u.commander_json, '$.name')) AS ids
       FROM turns u JOIN topics t USING (thread_key) GROUP BY t.session_key
       HAVING count(DISTINCT json_extract(u.commander_json, '$.id')) = 2 LIMIT 1`,
    )
    .get() as { key: string; ids: string };
  const [a, b] = JSON.parse(ids) as [string, string];
  assert.match(text((await read(`sessions/${key}`)).body), new RegExp(`发起人 (${a} 、 ?${b}|${b} 、 ?${a}) `));
});

it('the approvals page states the result of every request', async () => {
  const page = text((await read('approvals?show=all')).body);
  assert.match(page, /待审批/);
  assert.match(page, /已批准，仅本次 林晓/);
  assert.match(page, /已拒绝 周明/);
});

it('D-102, background jobs: lists who started them, from which task, the URL and status; the expiry can be changed right there; a stopped one says it was an admin; one that cannot be stopped says why and can be tried again', async () => {
  const at = new URL(web.url);
  const act = async (what: string, body: string) => {
    const headers = {
      origin: at.origin,
      referer: `${web.url}background`,
      'content-type': 'application/x-www-form-urlencoded',
    };
    const r = await fetch(new URL(`do/background-${what}`, web.url), { method: 'POST', headers, body });
    return text(await r.text());
  };
  const stop = (id: number) => act('stop', `id=${id}`);
  const list = text((await read('background?state=live')).body);
  assert.match(list, /订单预览页面 web 服务 http:\/\/192\.168\.1\.20:4173 运行中 周明 排查支付对账变慢 订单组提问/);
  assert.match(list, /端口 9000 尚未响应/);
  assert.doesNotMatch(list, /补齐优惠券流水/, 'finished ones are filtered out');
  const names = async (q: string) => {
    const { body } = await read(`background?${q}`);
    return [...body.matchAll(/href="background\/\d+">([^<]+)</g)].map(([, name]) => name);
  };
  const live = ['重新核对 7 月流水', '订单预览页面', '接口联调环境', '优惠券规则文档'];
  assert.deepEqual(await names(''), [...live, '补齐优惠券流水'], 'soonest to expire first, finished ones last');
  assert.deepEqual(await names('kind=run'), ['重新核对 7 月流水', '补齐优惠券流水']);
  assert.deepEqual(await names('person=feishu:on_p1&state=live'), ['订单预览页面']);
  assert.deepEqual(await names('text=4173'), ['订单预览页面']);
  assert.match(text((await read('background?text=没有这个')).body), /没有符合条件的后台任务 *$/);
  const { id, key } = jobs.named('订单预览页面');
  assert.match(text((await read(`background/${id}`)).body), /ready in 412 ms/);
  assert.match(text((await read(`part/background-log?id=${id}`)).body), /ready in 412 ms/);

  assert.match(await act('limit', `id=${id}&hours=0`), /「订单预览页面」已改为长期运行，服务没有中断/);
  assert.match(text((await read(`background/${id}`)).body), /到期时间 长期运行/);
  assert.deepEqual(
    (await names('')).slice(0, 4),
    [live[0], live[2], live[3], live[1]],
    'indefinite ones come after those with a limit',
  );
  assert.match(await act('limit', `id=${jobs.named('重新核对 7 月流水').id}&hours=0`), /该 web 服务不存在/);

  jobs.broken = '连不上 systemd';
  assert.match(await act('limit', `id=${id}&hours=24`), /无法更改「订单预览页面」的到期时间：连不上 systemd/);
  assert.match(
    text((await read(`background/${id}`)).body),
    /到期时间 长期运行/,
    'a change that failed leaves it as it was',
  );
  assert.match(await stop(id), /无法停止「订单预览页面」：连不上 systemd/);
  jobs.broken = '';
  assert.match(text((await read(`background/${id}`)).body), /进程仍在运行。请再次停止/);
  assert.match(await stop(id), /「订单预览页面」已结束/);
  assert.deepEqual(await jobs.look(key), { state: 'ended', how: 'signal', code: 'TERM' });
  const page = text((await read(`background/${id}`)).body);
  assert.match(page, /已停止 由管理员停止后台服务「订单预览页面」/);
  assert.doesNotMatch(page, /请再次停止/);
  assert.equal(
    (await fetch(new URL(`part/background-log?id=${id}`, web.url))).headers.get('x-done'),
    `background/${id}`,
  );
});

it('D-136: the overview has the problems of the last day and the Status page all of them, with the bug reports; the choice of who and which bot is only on the Status page', async () => {
  const overview = text((await read('')).body);
  assert.match(
    overview,
    /近 24 小时的运行问题.*上次分析于.*共 2 种问题.*立即分析.*工具 orders-db query 调用失败.*4 次/,
  );
  assert.doesNotMatch(overview, /缺陷报告|关闭/);
  const status = await read('status');
  const shown = text(status.body);
  assert.match(shown, /无法更新卡片 reply:954[^工]*3 次[^工]*已交给机器人/);
  assert.doesNotMatch(shown, /近 7 天没有/);
  assert.match(shown, /任务中调用 wait 失败.*可自行恢复或属于正常情况.*任务中调用 Bash 失败.*23 次/);
  assert.match(status.body, /href="https:\/\/github\.com\/milesradford99\/team-harness\/issues\/new\?title=/);
  const act = (name: string, body = {}) =>
    fetch(new URL(`do/${name}`, web.url), {
      method: 'POST',
      headers: { origin: new URL(web.url).origin, referer: new URL('status', web.url).href },
      body: new URLSearchParams(body),
    }).then(async (r) => text(await r.text()));
  assert.match(await act('problems-off'), /已关闭.*交给机器人分析并修复.*选择机器人/);
  assert.match(await act('problems-ask', { who: 'feishu:nobody', bot: 'first' }), /已不存在/);
  const [who, name] = [`feishu:${PEOPLE[0]?.[0]}`, PEOPLE[0]?.[1]];
  assert.match(await act('problems-ask', { who, bot: 'first' }), new RegExp(`等待 ${name} 在飞书中同意`));
  assert.ok(!new WatchedProblems(db).get()?.botName, 'with one bot the card does not name it');
});
