// Acceptance: one command opens the web page and leads from a machine with nothing to the first answer.
// The Feishu app is created with one click, and whoever confirms is the first admin; the GitHub App is created with one
// click, with repositories listed to pick from; an empty team repository gets the starting content automatically.
// Permissions changed in the admin console then apply in the group at once. Also guards INV-12: a page not opened from
// this machine cannot change anything.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSettings, Secrets } from '../../src/config/index.ts';
import { BrainProcess, CLI, NODE_ARGS, until } from '../support/brain.ts';
import { Lab, rows } from '../support/lab.ts';
import { APP_ID, APP_SECRET, MockFeishu } from '../support/mock-feishu.ts';
import { MockForge } from '../support/mock-forge.ts';
import { text, WebClient } from '../support/web-client.ts';

const KEY = `thmodel_${randomBytes(16).toString('hex')}`;
const TOKEN = `thsecret_${randomBytes(16).toString('hex')}`;
const PRELOAD = fileURLToPath(new URL('../support/feishu-here.mjs', import.meta.url));
const ADMIN = 'ou_admin1';
/** The service records cross-app IDs (D-88). */
const ADMIN_KEY = 'feishu:on_admin1';
const lab = new Lab();
let feishu: MockFeishu;
let forge: MockForge;
let dataDir: string;
let env: Record<string, string>;
let web: WebClient;

const node = (words: string[]) => [...NODE_ARGS, '--import', PRELOAD, CLI, ...words, '--data-dir', dataDir];

before(async () => {
  await lab.start('git', 'openssl');
  lab.mock.key = KEY;
  feishu = await MockFeishu.start();
  forge = new MockForge(lab.dir('forge-'), TOKEN);
  await forge.start();
  forge.addRepo('acme/team-harness-shared', undefined, { empty: true });
  dataDir = lab.dir('d-');
  env = { ...lab.trust(forge), TH_TEST_FEISHU: feishu.url };
  web = await WebClient.start(process.execPath, node([]), env);
});

after(async () => {
  await web?.stop();
  feishu?.close();
  await lab.close(forge);
});

describe('installing from the web page', { timeout: 300_000 }, () => {
  it('one command opens the wizard; going to a later step before the earlier ones are done leads back; switching the language stays at the step', async () => {
    assert.match(web.output, /在浏览器中(打开|访问)/);
    const first = await web.open('');
    assert.equal(web.at, 'guide/model', 'nothing is wrong with this machine, so it starts at the model');
    assert.match(text(first.body), /第 2 步，共 4 步：模型/);
    await web.open('guide/start');
    assert.equal(web.at, 'guide/model');

    // Switching the language keeps the step selected while waiting, and the same step comes back.
    const switched = async (step: string, to: string, name: RegExp) => {
      await web.open(`guide/${step}`);
      const wait = await web.press('language', { to, step });
      assert.match(wait.body, new RegExp(`href="guide/${step}" aria-current="step"`));
      const part = /data-poll="(part\/switching[^"]*)"/.exec(wait.body)?.[1] ?? '';
      const seen = await web.moved(part.replace('part/', ''));
      assert.equal(web.at, `guide/${step}`);
      assert.match(text(seen.body), name);
    };
    await switched('machine', 'en', /Step 1 of 4: Runtime environment/);
    await switched('model', 'zh', /第 2 步，共 4 步：模型/);
  });

  it('model: a wrong key says what the problem is right there and keeps what was filled in; a right one moves on', async () => {
    const model = { with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key' };
    const bad = await web.press('model-save', { ...model, key: 'wrong' });
    assert.match(text(bad.body), /API Key 无效或不完整/);
    assert.match(bad.body, new RegExp(`value="${lab.modelUrl}"`));
    assert.ok(!bad.body.includes('wrong'), 'the key is not put back on the page');
    lab.mock.images = 'see';
    await web.press('model-save', { ...model, key: KEY });
    assert.equal(readSettings(dataDir)?.model?.images, true, 'also checks whether it can see images');
    assert.equal(web.at, 'guide/feishu');
  });

  it('Feishu: one click creates the app, and whoever confirms is the first admin; missing permissions stop and are explained one by one, and it moves on once they are granted', async () => {
    const page = text((await web.open('guide/feishu')).body);
    assert.match(
      page,
      /自动在这台机器上安装开机启动的服务，并创建群组/,
      'says what will happen before the confirmation',
    );
    await until(() => feishu.apiCalls.includes('POST /oauth/v1/app/registration'), 5000, 'asks Feishu for a link');
    assert.match(await web.part('feishu-link'), /前往飞书创建应用/);
    await web.press('setup-service', { by: 'hand' });
    feishu.admin.lacks = ['im:message.group_at_msg:readonly', 'cardkit:card:write'];
    feishu.admin.confirmedBy = ADMIN;
    const lost = text((await web.moved('feishu-link')).body);
    assert.equal(web.at, 'guide/feishu');
    assert.match(lost, /已将你设为首位管理员/);
    assert.equal(feishu.dm(ADMIN).length, 1, 'a private greeting proves the ID is real');
    assert.match(lost, /缺少 2 项必需配置/);
    assert.match(lost, /未订阅 im\.message\.receive_v1/);
    assert.match(lost, /cardkit:card:write/);
    await web.press('feishu-ask', { app: 'cli_a1b2c3d4e5f60718' });
    const run = await web.moved('feishu-link');
    assert.equal(web.at, 'guide/start', 'does not stay on the Feishu page once everything is there');
    assert.match(text(run.body), /打开另一个终端运行/, 'chose not to install the service, and starts it themselves');
  });

  it('start using it: the group is created once the service is up, and a failure says why and can be retried; a question answered in the group leads to the beginner tour', async () => {
    feishu.fail('POST /im/v1/chats', 'status500');
    lab.adopt(BrainProcess.launch(process.execPath, node(['start']), env));
    await web.moved('alive');
    const seen = async () => text(await web.part('setting-up'));
    let now = '';
    for (const until = Date.now() + 30_000; !/重试/.test(now) && Date.now() < until; ) now = await seen();
    assert.match(now, /无法创建群组，.*飞书返回：.*也可以跳过群组，直接在飞书中私聊机器人/);
    assert.equal(feishu.members.size, 0);
    await web.press('setup-retry');
    const ready = await web.moved('setting-up');
    assert.match(text(ready.body), /打开群组“Team Harness” 群组已创建并启用，你已加入/);
    assert.equal(readSettings(dataDir)?.harness, 'team-harness://harness');
    const [chat] = feishu.members.keys();
    feishu.say({ chat: chat as string, user: ADMIN, text: '介绍一下你能为团队做什么', mention: true });
    const tour = await web.moved('first', 90_000);
    assert.equal(
      web.at,
      'tour',
      'getting the answer means it is installed, with no more clicks; the beginner tour follows',
    );
    assert.match(text(tour.body), /安装完成，机器人已回答第一个问题。 交给机器人一个任务 /);
    const home = await web.open('');
    assert.match(text(home.body), /机器人运行正常.*新手教程 已完成 0 \/ 7 下一步：交给机器人一个任务.*任务数 1 /);
    assert.match(text(home.body), /尚未配置代码平台 智能体还看不到团队的仓库/);
    assert.equal(feishu.members.size, 1, 'only one group was created');
    await web.open('guide/start');
    assert.equal(web.at, '', 'this step is gone after installation, and no more groups are created');
  });

  it('code platform: a GitHub App with one click; it moves on after repositories are picked, and connects the checked ones', async () => {
    const page = await web.open(`guide/code?on=github&host=${forge.host}`);
    const action = /action="(https:\/\/[^"]+\/settings\/apps\/new\?state=[^"]+)"/.exec(page.body)?.[1] as string;
    assert.equal(new URL(action).host, forge.host);
    assert.match(String(page.headers['content-security-policy']), new RegExp(`form-action [^;]*https://${forge.host}`));
    const [, quoted = ''] = /name="manifest" value="([^"]+)"/.exec(page.body) ?? [];
    const manifest = JSON.parse(quoted.replaceAll('&quot;', '"'));
    assert.equal(manifest.default_permissions.contents, 'write');
    assert.ok(!('workflows' in manifest.default_permissions), 'does not ask for permission to change CI configuration');

    // GitHub comes back with a one-time code.
    forge.setup.code = 'once';
    const state = new URL(action).searchParams.get('state');
    const back = await web.open(`${manifest.redirect_url}?code=once&state=${state}`);
    assert.match(text(back.body), /为 GitHub App 选择仓库/);
    forge.setup.installed.push('acme/order-service', 'acme/team-harness-shared');
    const pick = await web.moved('code-installed');
    assert.match(text(pick.body), /已勾选你在 GitHub 上选择的仓库/);
    assert.match(pick.body, /value="acme\/order-service" checked/, 'the ones checked on GitHub are checked already');
    assert.match(pick.body, /value="acme\/team-harness-shared">/, 'the one for the Harness repository does not count');
    await web.press('code-connect', { on: 'github', repo: 'acme/order-service' });
    assert.equal(web.at, 'tour', 'the tour is still going on, so back to it');
  });

  it('team repository: moved from this machine to an empty repository where the app is installed, so no other token is needed; says that the main branch is not protected', async () => {
    const page = await web.open('guide/harness?change=1&on=github');
    assert.match(page.body, /value="acme\/team-harness-shared"/, 'one with a similar name is already filled in');
    const done = await web.press('harness-save', { on: 'github', host: forge.host, url: 'acme/team-harness-shared' });
    assert.match(text(done.body), /已将本机的 Harness 仓库搬到代码平台/);
    assert.match(forge.git('acme/team-harness-shared', ['show', 'main:AGENTS.md']), /# Working agreement/);
    assert.match(forge.git('acme/team-harness-shared', ['show', 'main:env/setup.sh']), /apt-get install/);
    assert.match(text(await web.part('harness-checks')), /请为主干启用分支保护/);
  });

  it('admin console: granting and withdrawing permissions and disabling a group work at once, and each is recorded as done on this machine', async () => {
    const [chat] = [...feishu.members.keys()] as [string];
    feishu.members.get(chat)?.push(['ou_dev1', '小陈']);
    assert.doesNotMatch(text((await web.open('people')).body), /小陈/);
    const synced = text(await web.part('people-list'));
    assert.match(synced, /全部成员 2 .*小陈/, 'opening the page synchronizes, without another click');
    assert.doesNotMatch(synced, /未能从飞书同步/);
    const repo = await web.open(`repos/${encodeURIComponent('github/acme/order-service')}`);
    assert.match(repo.body, /type="hidden" name="what" value="github\/acme\/order-service"/);
    const person = await web.open('people/feishu%3Aon_dev1');
    assert.match(person.body, /type="checkbox" name="what" value="business"/);
    const what = `github/acme/order-service`;
    const both = { who: 'feishu:on_dev1', what: [what, 'business'], verb: 'write', days: '30' };
    const asks = new URLSearchParams({ verb: 'write', days: '30' });
    for (const x of both.what) asks.append('what', x);
    const will = text(await web.part(`grant-preview?${asks}`));
    assert.match(will, /将授予 2 项写入权限，有效期 30 天：github\/acme\/order-service、全部业务仓库/);
    assert.match(text((await web.press('grant', { ...both, what: [] })).body), /请至少选择一项/);
    const granted = await web.press('grant', both);
    assert.match(text(granted.body), /已授予 2 项：.*order-service，有效期 30 天；.*有效期 30 天/);
    const edge = () => rows(dataDir, `SELECT id FROM relations WHERE subject = 'user:feishu:on_dev1'`);
    assert.equal(edge().length, 2, 'still one entry each');
    for (const e of edge()) await web.press('edge-drop', { id: String(e.id) });
    assert.equal(edge().length, 0);
    await web.press('group-close', { group: chat });
    feishu.say({ chat, user: 'ou_dev1', text: '还能问吗', mention: true });
    await until(
      () => rows(dataDir, `SELECT * FROM turns WHERE status = 'held'`).length === 1,
      20_000,
      'a disabled group waits to be enabled',
    );
    const log = text((await web.open('changes')).body);
    assert.match(log, /移除 小陈 对 .*order-service 的写入权限.*本机操作/);
    const last = await web.press('admin', { who: ADMIN_KEY });
    assert.match(text(last.body), /至少需要保留一位管理员/);
  });

  it('admin console: systems are listed by category; connecting Feishu Docs says right there which wikis can be read', async () => {
    const page = async (at: string) => text((await web.open(at)).body);
    assert.match(await page('connections'), /代码平台 GitHub github .*所有已启用的群组/);
    const add = await page('connections/add');
    assert.match(
      add,
      /协作通讯 飞书文档 .*Slack .*云平台 阿里云 .*亚马逊云 .*腾讯云 .*火山引擎 .*监控 Prometheus .*数据库 /,
    );
    await web.open('systems/add/feishu');
    const form = { use: 'feishu', appId: APP_ID, level: 'all' };
    const lacks = await web.press('system-add', form);
    assert.match(text(lacks.body), /请填写 App Secret/);
    const none = await web.press('system-add', { ...form, secret: APP_SECRET });
    assert.equal(web.at, 'systems/feishu');
    assert.match(text(none.body), /已保存，但验证未通过：.*没有可读的知识库/);
    feishu.admin.spaces = ['研发手册'];
    const good = await web.press('system-check', { name: 'feishu' });
    assert.match(text(good.body), /可以读取的知识库：研发手册.*docs 文档和知识库 业务 仅管理员 全部已启用群组/);
    assert.ok(!good.body.includes(APP_SECRET));
    assert.match(await page('connections'), /协作通讯 飞书文档 .*feishu .*已启用 .*代码平台/);
  });

  it('admin console: connecting monitoring verifies as soon as the address and credential are filled in; a configuration changed by hand is not overwritten by the form', async () => {
    const asked: string[] = [];
    const server = createServer((q, r) => {
      asked.push(`${q.url} ${q.headers.authorization ?? ''}`);
      r.end('{"status":"success"}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await web.open('systems/add/prometheus');
    const form = { use: 'prometheus', url, level: 'all' };
    const good = await web.press('system-add', form);
    server.close();
    assert.equal(web.at, 'systems/prometheus');
    assert.match(text(good.body), /连接正常/);
    assert.deepEqual(asked, ['/api/v1/query?query=1 ']);
    const db = new DatabaseSync(join(dataDir, 'brain.db'), { timeout: 5000 });
    db.exec(`UPDATE systems SET config_json = json_remove(config_json, '$.routes[0]') WHERE name = 'prometheus'`);
    db.close();
    await web.open('systems/add/prometheus');
    const again = await web.press('system-add', form);
    assert.match(text(again.body), /已有名为 prometheus 的系统，它使用自定义的配置/);
  });

  it("the code platform's token (D-117): the expiry date is looked up automatically; a missing one is filled in right on the Status page, and an unrecognized one is not saved", async () => {
    const { setup } = forge;
    const expires = () => new Secrets(dataDir).list().find((k) => k.name === 'github')?.expires;
    setup.reachable.push('acme/order-service');
    setup.expires = '2031-05-06';
    const manual = /为 acme\/team-harness-shared 的主干启用保护/;
    assert.match(await web.part('checks'), manual, 'says where to go for what the admin console cannot do');
    await web.press('code-redo', { on: 'github' });
    await web.press('code-token', { on: 'github', host: forge.host, token: TOKEN });
    await web.press('code-connect', { on: 'github', repo: 'acme/order-service' });
    assert.equal(expires(), '2031-05-06');
    new Secrets(dataDir).remove('github');
    setup.expires = '2031-07-08';
    const checks = await web.part('checks');
    assert.match(
      checks,
      /github 缺少凭据 github(?:(?!<li>)[\s\S])*填写(?:(?!<li>)[\s\S])*do\/key-set/,
      'filled in right next to this item',
    );
    await web.open('status');
    const bad = await web.press('key-set', { name: 'github', value: 'nope' });
    assert.match(text(bad.body), /凭据未保存。.*认证失败/);
    assert.equal(expires(), undefined);
    const dated = await web.press('key-set', { name: 'github', value: 'nope', expires: '2032-01-01' });
    assert.match(
      text(dated.body),
      /凭据未保存。.*认证失败/,
      'the platform must accept it even with a date filled in by hand',
    );
    assert.equal(expires(), undefined);
    const good = await web.press('key-set', { name: 'github', value: TOKEN });
    assert.match(text(good.body), /已保存，立即生效。将于 2031-07-08 到期/);
    assert.equal(expires(), '2031-07-08');
    new Secrets(dataDir).remove('feishu-docs');
    assert.match(text((await web.open('systems/feishu')).body), /尚未配置凭据 feishu-docs/);
    const other = await web.press('key-set', { name: 'feishu-docs', value: APP_SECRET });
    assert.match(
      text(other.body),
      /feishu-docs 已保存，立即生效。 /,
      'no lookup of expiry dates for anything but a code platform',
    );
  });

  it('INV-12: clicks on a page not opened from this machine change nothing', async () => {
    const origin = new URL(web.base).origin;
    const body = 'who=feishu%3Aou_evil&on=1';
    const post = (path: string, headers: Record<string, string>) => web.raw(path, { method: 'POST', headers, body });
    const cases = {
      别的网站发来的: await post('do/admin', { origin: 'https://evil.example' }),
      没说从哪来的: await post('do/admin', {}),
      没有口令的: await post('/x/do/admin', { origin }),
      域名指到本机的: await post('do/admin', { origin: 'http://evil.example', host: 'evil.example' }),
      伪造GitHub跳回来的: await web.raw('/back/guess?code=x&state=guess'),
    };
    for (const [name, r] of Object.entries(cases)) {
      assert.equal(r.status, 403, name);
      assert.equal(
        r.headers.location,
        undefined,
        `${name}: the address of the admin console contains a token, which must not be passed on`,
      );
    }
    assert.equal(rows(dataDir, `SELECT * FROM relations WHERE subject LIKE '%on_evil%'`).length, 0);
  });

  it('keys do not appear on the screen, the web page or in the configuration', async () => {
    const pages = await Promise.all(['', 'keys', 'connections', 'status', 'guide/model'].map((p) => web.open(p)));
    const seen = [web.output, readFileSync(join(dataDir, 'config.json'), 'utf8'), ...pages.map((p) => p.body)].join('');
    for (const secret of [KEY, TOKEN, APP_SECRET, 'PRIVATE KEY']) assert.ok(!seen.includes(secret));
  });
});
