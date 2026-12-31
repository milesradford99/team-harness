import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ToolOutcome, ToolProcess } from '../contracts/index.ts';
import { parseTool } from './manifest.ts';
import { type LoginTokens, Runs } from './run.ts';

const NO_LOGINS: LoginTokens = {
  problem: () => undefined,
  token: () => Promise.reject(new Error('not signed in or authorized')),
};

it('a page jump interrupted the command: reads run again, writes are not sent twice; anything that has not started can run again (D-93)', async () => {
  const content = JSON.stringify({ description: 'x', use: 'opencli', resources: ['zhihu', '36kr'] });
  const tool = parseTool('opencli', [{ path: 'tool.json', content }]);
  const started: ToolProcess[] = [];
  const all = async (words: string, out: string) => {
    started.length = 0;
    const run = async (p: ToolProcess): Promise<ToolOutcome> => {
      started.push(p);
      return started.length > 1 ? { code: 0, out: '好了', err: '' } : { code: 1, out, err: '' };
    };
    const r = await new Runs({ run, install: async () => {}, tidy() {} }, () => undefined, NO_LOGINS).exec(
      tool,
      words.split(' '),
    );
    return [started.length, r.ok];
  };
  const moved = 'Inspected target navigated or closed';
  assert.deepEqual(await all('zhihu search x', moved), [2, true]);
  assert.deepEqual(await all('zhihu like x', moved), [1, false]);
  assert.deepEqual(await all('zhihu like x', `Pre-navigation to https://www.zhihu.com failed: ${moved}`), [2, true]);
  assert.deepEqual(await all('zhihu search x', '别的错误'), [1, false]);
  assert.deepEqual(started[0]?.browser, { hosts: ['zhihu.com'] });
  await all('36kr news', '');
  assert.equal(started[0]?.browser, undefined, 'a site that needs no browser opens no tab');
  await all('zhihu search --help', '');
  assert.equal(started[0]?.browser, undefined, 'neither does looking up usage');
});

it("exit code 77 is first checked against the website's own sign-in check: still signed in means it was not a sign-in problem (D-93)", async () => {
  const content = JSON.stringify({ description: 'x', use: 'opencli', resources: ['zhihu'] });
  const tool = parseTool('opencli', [{ path: 'tool.json', content }]);
  const run = async (words: string[], replies: Record<string, number>, attached?: ToolProcess['attached']) => {
    const seen: string[] = [];
    const processes: ToolProcess[] = [];
    const runner = async (p: ToolProcess): Promise<ToolOutcome> => {
      const action = p.argv.includes('question') ? 'question' : 'whoami';
      seen.push(action);
      processes.push(p);
      const code = replies[action] ?? 0;
      return { code, out: code ? '{"ok":false}' : '[]', err: code === 77 ? '需要登录或通过验证' : '' };
    };
    const runs = new Runs({ run: runner, install: async () => {}, tidy() {} }, () => undefined, NO_LOGINS);
    return { r: await runs.exec(tool, words, attached), seen, processes };
  };
  const rejected = await run(['zhihu', 'question', '1'], { question: 77 }, [
    { path: 'a.txt', content: Buffer.from('x') },
  ]);
  assert.deepEqual(rejected.seen, ['question', 'whoami']);
  assert.equal(
    rejected.processes[1]?.attached,
    undefined,
    "the sign-in check does not get the original command's attachments",
  );
  assert.equal(rejected.r.ok, false);
  assert.equal(rejected.r.login, undefined, 'still signed in, so not a sign-in problem and admins are not notified');
  assert.match(rejected.r.text, /登录状态正常/);
  assert.doesNotMatch(rejected.r.text, /需要登录或通过验证/);
  const lost = await run(['zhihu', 'question', '1'], { question: 77, whoami: 77 });
  assert.deepEqual(lost.seen, ['question', 'whoami']);
  assert.equal(lost.r.login, '知乎', 'only a failed sign-in check means signed out');
  assert.equal(lost.r.blocked, false);
  const checkBlocked = await run(['zhihu', 'question', '1'], { question: 77, whoami: 78 });
  assert.deepEqual(checkBlocked.seen, ['question', 'whoami']);
  assert.equal(checkBlocked.r.blocked, true, 'verification triggered during the sign-in check keeps the pause mark');
  assert.equal(checkBlocked.r.login, '知乎');
  const check = await run(['zhihu', 'whoami'], { whoami: 77 });
  assert.deepEqual(check.seen, ['whoami'], 'a failed sign-in check does not need another one');
  assert.equal(check.r.login, '知乎');
  const blocked = await run(['zhihu', 'question', '1'], { question: 78 });
  assert.deepEqual(blocked.seen, ['question'], 'a verification request does not check the sign-in');
  assert.equal(blocked.r.blocked, true);
  assert.equal(blocked.r.login, '知乎');
});

it('a website with several sign-ins is checked by command: not being signed in to the creator platform does not affect the main site (D-93)', async () => {
  const content = JSON.stringify({ description: 'x', use: 'opencli', resources: ['xiaohongshu', 'douyin'] });
  const tool = parseTool('opencli', [{ path: 'tool.json', content }]);
  const run = async (words: string[], replies: Record<string, number>) => {
    const seen: string[] = [];
    const runner = async (p: ToolProcess): Promise<ToolOutcome> => {
      const action = p.argv[3] ?? '';
      seen.push(action);
      const code = replies[action] ?? 0;
      return { code, out: code ? '{"ok":false}' : '[]', err: code === 77 ? '需要登录或通过验证' : '' };
    };
    const runs = new Runs({ run: runner, install: async () => {}, tidy() {} }, () => undefined, NO_LOGINS);
    return { r: await runs.exec(tool, words), seen };
  };
  const xhsRead = await run(['xiaohongshu', 'note', '1'], { note: 77, whoami: 77 });
  assert.deepEqual(
    xhsRead.seen,
    ['note', 'search'],
    'commands for the main site check only the main site, not the creator platform',
  );
  assert.equal(xhsRead.r.login, undefined);
  assert.match(xhsRead.r.text, /小红书 拒绝了这次请求，登录状态正常/);
  const xhsPost = await run(['xiaohongshu', 'publish', 'x'], { publish: 77, whoami: 77 });
  assert.deepEqual(xhsPost.seen, ['publish', 'whoami'], 'posting commands check the creator platform');
  assert.equal(xhsPost.r.login, '小红书创作平台（发布笔记）');
  const dyRead = await run(['douyin', 'detail', '1'], { detail: 77, whoami: 77 });
  assert.deepEqual(dyRead.seen, ['detail', 'search']);
  assert.equal(dyRead.r.login, undefined);
  const dyHashtag = await run(['douyin', 'hashtag', '1'], { hashtag: 77, whoami: 77 });
  assert.deepEqual(dyHashtag.seen, ['hashtag', 'whoami']);
  assert.equal(dyHashtag.r.login, '抖音创作者中心（发布作品）');
});

it('at most 4 browser calls run at once, a queue does not hold up other tools, and the next one starts when a place frees up (D-93)', {
  timeout: 10_000,
}, async () => {
  const content = JSON.stringify({ description: 'x', use: 'opencli', resources: ['zhihu', '36kr'] });
  const tool = parseTool('opencli', [{ path: 'tool.json', content }]);
  const going: (() => void)[] = [];
  const run = (p: ToolProcess) =>
    p.browser
      ? new Promise<ToolOutcome>((ok) => going.push(() => ok({ code: 0, out: '好了', err: '' })))
      : Promise.resolve({ code: 0, out: '新闻', err: '' });
  const runs = new Runs({ run, install: async () => {}, tidy() {} }, () => undefined, NO_LOGINS);
  const all = Array.from({ length: 10 }, (_, i) => runs.exec(tool, ['zhihu', 'search', `${i}`]));
  assert.equal((await runs.exec(tool, ['36kr', 'news'])).text, '新闻');
  assert.equal(going.length, 4);
  going[0]?.();
  await all[0];
  assert.equal(going.length, 5);
  for (let i = 1; i < 10; i++) {
    going[i]?.();
    await all[i];
  }
  assert.equal(going.length, 10);
});
