// Contract: everything written by the service that an agent actually receives is registered in the list of parts
// (D-84), so that the Prompts page shows maintainers all of it.
// Really starts Claude Code and Pi on this machine and checks the first request, without calling a model. Other cases
// are checked when scenario tests end (test/support/prompt-doc.ts).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMITS } from '../../scripts/governance/prompt-limits.ts';
import { catalog } from '../../scripts/prompts.ts';
import { type Captured, oursIn, type Scene, split, startWeb, total } from '../../src/brain/index.ts';
import { backgroundProblem } from '../../src/executor/index.ts';
import { seed } from '../support/demo-seed.ts';
import { undocumented } from '../support/prompt-doc.ts';
import { promptStage } from '../support/prompt-stage.ts';
import { text } from '../support/web-client.ts';

const root = mkdtempSync(join(tmpdir(), 'th-prompts-'));
let stage: Awaited<ReturnType<typeof promptStage>>;
/** The model address already set on the machine; capturing prompts must never touch it. */
const real: string[] = [];
const upstream = createServer((req, res) => {
  real.push(`${req.method} ${req.url}`);
  res.writeHead(500).end();
});
const askOf = (got: Captured, scene: Scene) => {
  const shot = got[scene];
  assert.ok(typeof shot === 'object', `did not capture ${scene}: ${shot}`);
  return shot.ask;
};
const textOf = (got: Captured, scene: Scene) => JSON.stringify(askOf(got, scene));

/** Every part over the limit, with its largest pieces (D-111). */
function tooLarge(agent: keyof typeof LIMITS, got: Captured): string[] {
  return Object.entries(LIMITS[agent]).flatMap(([owner, most]) =>
    Object.entries(most).flatMap(([scene, limit]) => {
      const shot = got[scene as Scene];
      assert.ok(typeof shot === 'object');
      const list = split(shot.ask, shot.mine).flatMap((g) => (g.owner === owner ? g.list : []));
      const top = list.toSorted((a, b) => b.size - a.size).slice(0, 5);
      const size = total(list);
      return size <= limit
        ? []
        : [
            `${agent} ${scene}, ${owner}: ${size}, limit ${limit}. Largest sections: ${top.map((s) => `${s.name} ${s.size}`).join(', ')}`,
          ];
    }),
  );
}

before(async () => {
  stage = await promptStage(root);
  await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  Object.assign(process.env, { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: 'mine' });
  mkdirSync(join(stage.home, '.claude'));
  // An address in the settings overrides the environment variable, and must be overridden too.
  const env = { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: 'mine' };
  writeFileSync(join(stage.home, '.claude/settings.json'), JSON.stringify({ env }));
});
after(() => {
  upstream.close();
  stage.close();
  rmSync(root, { recursive: true, force: true });
});

describe('captured prompts', () => {
  for (const agent of ['claude-code', 'pi'] as const) {
    it(`${agent}: every scene can be captured, everything in it is registered and within the limit, no real model is reached and no session is left behind`, async () => {
      const got = await stage.capture(agent);
      for (const scene of ['front', 'task', 'topic'] as const) {
        assert.deepEqual(undocumented(textOf(got, scene)), [], `not registered in scripts/prompts.ts (${scene})`);
        // D-128: nothing of ours, the memory of Pi included, comes after the instructions of the group.
        const { system = '' } = askOf(got, scene);
        const all = typeof system === 'string' ? system : system.map((b) => b.text ?? '').join('\n');
        assert.match(all.slice(...oursIn(all)), /<\/group_instructions>\s*$/, scene);
      }
      const how =
        '提示词超过上限：先删掉用不上的；每一轮都需要的，调高 scripts/governance/prompt-limits.ts，并在 PR 的“需要你看”里写“提示词上限”和理由';
      assert.deepEqual(tooLarge(agent, got), [], how);
      assert.match(textOf(got, 'front'), /You are the bot's front desk in this group/);
      assert.match(textOf(got, 'task'), /# You are working on a background task/);
      assert.doesNotMatch(textOf(got, 'topic'), /# You are working on a background task/);
      assert.match(textOf(got, 'topic'), /# Repositories\b[\s\S]*th-repo search/);
      // Some tools exist only on some machines; they must be captured too, or the limit would miss them.
      if (!(await backgroundProblem())) assert.match(textOf(got, 'topic'), /run_background/);
      // With a path of the session in it, every task would start differently and later ones could not use the cache
      // written by earlier ones (D-121). Pi itself puts the working directory in there.
      for (const scene of agent === 'claude-code' ? (['task', 'topic'] as const) : []) {
        const { system, tools } = askOf(got, scene);
        const sent = JSON.stringify([system, tools]);
        assert.match(sent, /# Sending files/);
        assert.ok(
          !sent.includes(`${stage.state.dataDir}/s/`),
          `the system prompt or a tool contains a path of the session (${scene})`,
        );
      }
      assert.deepEqual(real, []);
      assert.deepEqual(readdirSync(join(stage.state.dataDir, 's')), []);
    });
  }
});

it('when the agent cannot start, every scene says why and nothing waits forever', async () => {
  const path = process.env.PATH;
  // Not the directory of node: on machines with a global pi, it is right there.
  process.env.PATH = '/usr/bin:/bin';
  try {
    const got = await stage.capture('pi');
    assert.match(String(got.front), /未找到 pi/);
    assert.equal(got.topic, got.front);
    // Installed, but exits as soon as it starts.
    writeFileSync(join(stage.home, 'pi'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    process.env.PATH = `${stage.home}:${path}`;
    assert.equal((await stage.capture('pi')).front, 'Pi 未返回回答即已退出');
  } finally {
    process.env.PATH = path;
  }
});

it('the Prompts page: captures by itself when opened and then shows the text; captures again after changing the agent; says where to look when no list is registered', async () => {
  // Only after a finished task does it open the admin console instead of the setup wizard.
  seed(stage.state.db, stage.state.dataDir);
  const web = await startWeb(stage.state, { port: 0 });
  const read = async (path: string) => {
    const r = await fetch(new URL(path, web.url));
    return { body: await r.text(), go: r.headers.get('x-done') };
  };
  const captured = async (agent: 'claude-code' | 'pi') => {
    stage.use(agent);
    assert.match((await read('prompts?scene=front')).body, /正在本机启动智能体/);
    for (;;) {
      const { go } = await read('part/prompts?scene=front');
      if (go) return text((await read(go)).body);
      await sleep(50);
    }
  };
  try {
    const claude = await captured('claude-code');
    assert.match(claude, /You are the bot's front desk in this group/);
    assert.match(claude, /合计 [\d,]+ /);
    assert.doesNotMatch(claude, /正在本机启动智能体|未能抓取/);
    assert.match(await captured('pi'), /You are the bot's front desk in this group/);
    const again = {
      method: 'POST',
      headers: { origin: new URL(web.url).origin },
      body: new URLSearchParams({ bot: 'first' }),
    };
    assert.doesNotMatch((await read('prompts')).body, /正在本机启动/);
    await fetch(new URL('do/prompts-again', web.url), again);
    assert.match((await read('prompts')).body, /正在本机启动/);
    const all = (await read('prompts?view=all')).body;
    assert.match(text(all), /没有片段清单/);
    assert.deepEqual(all.match(/<nav class="tabs".*?<\/nav>/s)?.[0].match(/(?<=aria-current="page">)[^<]+/g), [
      '全部片段',
    ]);
  } finally {
    await web.close();
  }
});

it('a part or a tool that is not registered is found by the check', () => {
  const sent = (system: string, tool: string) =>
    JSON.stringify({
      system,
      tools: [
        { name: tool, description: '' },
        { name: 'Bash', description: '自带的不管' },
      ],
    });
  const known =
    "Built-in prompt\n# Answering in the group\nThe team's repositories are listed in projects/README.md. None is in the working directory at first: `th-repo open <name>` takes one out, and `th-repo search <pattern>` searches all of them. Use these instead of git clone; the list explains how.";
  assert.deepEqual(undocumented(sent(known, 'mcp__team__wait')), []);
  // What we write starts with one of these three. When the start changes, parts.ts must change too, or nothing is
  // checked at all.
  const starts = catalog().flatMap((c) => c.list.filter((p) => /^(角色说明|在群里回答)/.test(p.title)));
  assert.equal(starts.length, 3);
  for (const { text } of starts)
    assert.deepEqual(undocumented(sent(`自带的提示\n${text}\n新加的一段`, 'mcp__team__wait')), ['新加的一段']);
  assert.deepEqual(undocumented(sent(`${known}\n新加的一段`, 'mcp__team__new')), ['新加的一段', 'tool new']);
});
