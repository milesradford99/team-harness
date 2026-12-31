// The real GitHub: two test repositories and a GitHub App installed only on them, with a mock model, so no model quota
// is used. Runs automatically when CI has the private key (.github/workflows/github.yml).
//   TH_TEST_APP_KEY=private_key TH_TEST_APP_ID=… TH_TEST_REPOS=owner/code_repo,owner/harness_repo npm run
//   test:real:github
// Checks what the mock platform cannot prove: the app issues tokens with exactly the right scope, git, curl and gh in
// the sandbox can use them, GitHub itself stops anything beyond that, and every address in the preset exists on the
// real platform. Opens one PR each time, then closes it and deletes the branch; empty repositories first get some
// content.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Issuers, presetSystem } from '../../src/gateway/index.ts';
import { BrainProcess, CLI, NODE_ARGS } from '../support/brain.ts';
import { bash, Lab, rows, turn } from '../support/lab.ts';
import { text, WebClient } from '../support/web-client.ts';

const need = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`${name} is not set. This test runs on the real GitHub; see the top of the file for usage.`);
    process.exit(2);
  }
  return v;
};
const PEM = need('TH_TEST_APP_KEY').replaceAll('\r', '');
const APP = need('TH_TEST_APP_ID');
const [CODE, HARNESS] = need('TH_TEST_REPOS').toLowerCase().split(',') as [string, string];
const API = 'https://api.github.com';
const BRANCH = `th-test/${Date.now()}-${randomBytes(2).toString('hex')}`;

const lab = new Lab();
let dataDir: string;
let b: BrainProcess;
const issuer = new Issuers(() => PEM).of(presetSystem('github', { resources: [CODE], appId: APP }));
assert.ok(issuer);

/** For the test's own checks and cleanup, without the brain. */
async function gh(repo: string, path: string, method = 'GET', body?: object) {
  const r = await fetch(`${API}/repos/${repo}${path}`, {
    method,
    headers: { authorization: `Bearer ${await issuer?.token([repo], 'write')}`, accept: 'application/vnd.github+json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
}
const run = (words: string[], input = '') =>
  BrainProcess.command(process.execPath, [...NODE_ARGS, CLI, ...words, '--data-dir', dataDir], {}, input);
async function ok(words: string[], input = ''): Promise<string> {
  const r = await run(words, input);
  assert.equal(r.status, 0, `team-harness ${words.join(' ')}\n${r.stdout}${r.stderr}`);
  return r.stdout;
}
/** The open PRs from this run. */
const pulls = async () =>
  (await gh(CODE, `/pulls?state=all&head=${CODE.split('/')[0]}:${BRANCH}`)).body as {
    number: number;
    state: string;
    comments_url: string;
    user: { login: string };
  }[];

before(async () => {
  await lab.start('git', 'gh', 'curl');
  const installed = (await issuer?.repositories?.()) ?? [];
  const missing = [CODE, HARNESS].filter((r) => !installed.includes(r));
  assert.deepEqual(
    missing,
    [],
    `The app is not installed on these repositories. It is installed on: ${installed.join(', ') || 'none'}`,
  );
  // A new repository without commits has no main branch, so add a file first.
  if ((await gh(CODE, '/commits?per_page=1')).status === 409) {
    const content = Buffer.from('# Test repository for team-harness\n').toString('base64');
    const r = await gh(CODE, '/contents/README.md', 'PUT', { message: 'init', content });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  dataDir = lab.dir('gh-');
  const repo = CODE.split('/')[1];
  // gh prints extra hints around the result when it notices an agent, so do not cut off the result.
  const show = '2>&1 | tail -20';
  // Once in a while every GraphQL request returned 403 although the gateway refused nothing: print GitHub's own words
  // when it happens again.
  const why =
    `if gh api graphql -f query='{viewer{login}}' 2>&1 | grep -q 'HTTP 403'; then echo '== GraphQL refused; the original reply:'; ` +
    `curl -sSi -d '{"query":"{viewer{login}}"}' ${API}/graphql | head -c 1500; fi`;
  Object.assign(lab.scripts, {
    pr: bash(
      `cd projects/${repo} && git checkout -qb ${BRANCH} && date >> th-test.md && git add -A && git commit -qm 'th test' && ` +
        `git push -q origin HEAD:refs/heads/${BRANCH} ${show}; gh pr create --title 'th automated test' --body 'Closed automatically when the test ends' --head ${BRANCH} --base "$(git rev-parse --abbrev-ref origin/HEAD | cut -d/ -f2)" ${show}; ${why}`,
      'Done\nResult: {{result}}\nGateway: {{denials}}',
    ),
    look: bash(
      `cd projects/${repo} && gh pr view ${BRANCH} --json number,title -q .title ${show}; n=$(gh pr view ${BRANCH} --json number -q .number); ` +
        `curl -sS -X POST -d '{"body":"rest"}' ${API}/repos/${CODE}/issues/$n/comments | grep -c '"body": *"rest"'; gh pr comment $n --body graphql ${show}`,
      'Done\nResult: {{result}}\nGateway: {{denials}}',
    ),
    // Someone without write access: the gateway stops the push; for GraphQL the token is read-only, and GitHub stops
    // it.
    sneak: bash(
      `cd projects/${repo} && git checkout -qB x && date >> x.md && git add -A && git commit -qm x && git push -q origin HEAD:refs/heads/${BRANCH}-x ${show}; ` +
        `n=$(gh pr view ${BRANCH} --json number -q .number); echo "sees $n"; gh pr comment $n --body sneak ${show}; ${why}`,
      'Done\nResult: {{result}}\nGateway: {{denials}}',
    ),
    // Someone with write access uses GraphQL to write to another repository they can only read.
    cross: bash(`gh issue create -R ${HARNESS} --title sneak --body x ${show}`, 'Done\nResult: {{result}}'),
  });
});

after(async () => {
  try {
    for (const p of await pulls()) await gh(CODE, `/pulls/${p.number}`, 'PATCH', { state: 'closed' });
    await gh(CODE, `/git/refs/heads/${BRANCH}`, 'DELETE');
  } finally {
    // Unless closed, the process hangs after an earlier failure and the error is never printed.
    await lab.close();
  }
});

describe('the real GitHub', { timeout: 600_000 }, () => {
  it('connecting: only the app, with no other token for the Harness repository; the page lists the repositories and adds the starting content, and doctor passes everything', async () => {
    await ok(['key', 'set', 'github-app'], `${PEM}\n`);
    console.log(await ok(['connect', 'github', '--repos', `${CODE},${HARNESS}`, '--app-id', APP, '--yes']));
    const web = await WebClient.start(process.execPath, [...NODE_ARGS, CLI, '--data-dir', dataDir]);
    try {
      const model = { with: 'other', url: lab.modelUrl, name: 'claude-sonnet-5-5', auth: 'x-api-key', key: 'k' };
      await web.press('model-save', model);
      await web.press('terminal');
      const repos = await web.open('guide/code');
      for (const r of [CODE, HARNESS]) assert.ok(repos.body.includes(r), `the page offers ${r}: ${text(repos.body)}`);
      const saved = text((await web.press('harness-save', { on: 'github', url: HARNESS })).body);
      assert.match(saved, /Harness 仓库(已连接|已初始化|搬到代码平台)/);
      await web.press('finish');
    } finally {
      await web.stop();
    }
    const doctor = await ok(['doctor']);
    console.log(doctor);
    assert.match(doctor, /✓ Harness 仓库连接正常/);
    assert.match(doctor, /✓ github 连接正常，2 个仓库可以拉取/);
    assert.match(doctor, /Harness 仓库的 \S+ 分支(未受保护|已受保护)/);
    await ok(['admin', 'add', 'terminal:ops-carol']);
    await ok(['open', 'terminal:main']);
    await ok(['grant', 'terminal:dev-dan', 'write', `github/${CODE}`]);
    b = lab.adopt(
      BrainProcess.start({
        dataDir,
        modelUrl: lab.modelUrl,
        user: 'dev-dan',
        settings: { harness: `https://github.com/${HARNESS}.git` },
      }),
    );
  });

  it('someone with permission: git pushes a branch, gh opens a PR, views and comments, and the API comments', async () => {
    const made = await turn(b, 'SCRIPT:pr 修一下');
    assert.match(made, new RegExp(`https://github\\.com/${CODE}/pull/\\d+`, 'i'), made);
    const [pr] = await pulls();
    assert.equal(pr?.state, 'open');
    assert.match(pr?.user.login ?? '', /\[bot\]$/, 'the PR is opened by the app, not by a personal account');
    const looked = await turn(b, 'SCRIPT:look 看看');
    assert.match(looked, /(^|Result: )th automated test\n[\s\S]*^1$/m, looked);
    const said = (await gh(CODE, `/issues/${pr?.number}/comments`)).body as { body: string }[];
    assert.deepEqual(said.map((c) => c.body).sort(), ['graphql', 'rest']);
  });

  it('someone without write access: the gateway stops the push and opens a request; GraphQL can read but not write, stopped by GitHub (INV-03)', async () => {
    b.send('/as pm-bob');
    const out = await turn(b, 'SCRIPT:sneak x');
    assert.match(out, /Gateway: .*pm-bob 没有 .* 的写入权限.*已提交申请/, out);
    const [pr] = await pulls();
    assert.match(out, new RegExp(`sees ${pr?.number}`), out);
    assert.equal((await gh(CODE, `/git/ref/heads/${BRANCH}-x`)).status, 404);
    const said = (await gh(CODE, `/issues/${pr?.number}/comments`)).body as { body: string }[];
    assert.ok(!said.some((c) => c.body === 'sneak'), out);
  });

  it('writing to another read-only repository with GraphQL: the token does not cover it, so nothing is written (INV-03)', async () => {
    b.send('/as dev-dan');
    const out = await turn(b, 'SCRIPT:cross x');
    const issues = (await gh(HARNESS, '/issues?state=all')).body as { title: string }[];
    assert.ok(!issues.some((i) => i.title === 'sneak'), out);
    const log = rows(dataDir, `SELECT action, credential FROM egress_log WHERE action LIKE 'graphql%'`);
    assert.ok(
      log.some((r) => r.action === `graphql write ${CODE}`) &&
        log.every((r) => !String(r.action).includes('write') || !String(r.action).includes(HARNESS)),
    );
  });

  it('every readable address in the preset exists on the real platform and can be read with a read token', async () => {
    const [pr] = await pulls();
    const main = ((await gh(CODE, '')).body as { default_branch: string }).default_branch;
    const sha = ((await gh(CODE, `/commits/${main}`)).body as { sha: string }).sha;
    const comments = (await gh(CODE, `/issues/${pr?.number}/comments`)).body as { id: number }[];
    const runs = ((await gh(CODE, '/actions/runs')).body as { workflow_runs?: { id: number }[] }).workflow_runs ?? [];
    const releases = (await gh(CODE, '/releases')).body as { id: number }[];
    const fill = (path: string): string | undefined => {
      if (/\/actions\/jobs\//.test(path)) return undefined;
      const id = /comments\/:id/.test(path)
        ? comments[0]?.id
        : /releases\/:id/.test(path)
          ? releases[0]?.id
          : runs[0]?.id;
      const values: Record<string, unknown> = {
        number: pr?.number,
        ref: main,
        branch: main,
        range: `${sha}...${main}`,
        path: 'README.md',
        id,
      };
      const used = [...path.matchAll(/:(\w+)\+?/g)].map((m) => values[m[1] as string]);
      if (used.includes(undefined)) return undefined;
      return path
        .replace(/:(\w+)\+?/g, () => encodeURIComponent(String(used.shift())))
        .replace('/repos/{owner}/{repo}', '');
    };
    const token = await issuer?.token([CODE], 'read');
    const untested: string[] = [];
    const wrong: string[] = [];
    for (const r of presetSystem('github', { resources: [CODE], appId: APP }).routes) {
      if (r.method && !r.method.includes('GET')) continue;
      const path = fill(r.path);
      if (path === undefined) {
        untested.push(r.path);
        continue;
      }
      const res = await fetch(`${API}/repos/${CODE}${path}`, { headers: { authorization: `Bearer ${token}` } });
      // Asking "is it merged" returns 404 when it is not.
      const fine = res.ok || (res.status === 404 && r.path.endsWith('/merge'));
      if (!fine) wrong.push(`${res.status} ${r.path} ${(await res.text()).slice(0, 120)}`);
    }
    console.log(`Not tried, for lack of matching content: ${untested.join(', ') || 'none'}`);
    assert.deepEqual(wrong, []);
  });
});
