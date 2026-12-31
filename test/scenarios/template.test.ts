// Acceptance: after an upgrade, a Harness repository set up earlier follows the new template by itself (D-83). The
// service process is real, with the repository on the mock code platform.
// The cases of merging are in test/contracts/template.test.ts; this only checks the whole: a silent update that new
// threads use, and one private message to admins when the main branch is protected.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { seedHarness, TEMPLATE } from '../../src/config/index.ts';
import { type BrainProcess, until } from '../support/brain.ts';
import { Lab, setupAccess, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const OLD = { version: 0, files: { 'AGENTS.md': '- OLD-RULE\n', 'README.md': '# 旧的说明\n' } };
const lab = new Lab();
let forge: MockForge;

/** A repository started from an old template; returns where it is on disk. */
async function oldRepo(name: string): Promise<string> {
  forge.addRepo(name);
  forge.git(name, ['update-ref', '-d', 'refs/heads/main']);
  const url = join(forge.repoRoot, `${name}.git`);
  await seedHarness(
    { dataDir: lab.dir('seed-'), url, token: () => undefined },
    { channel: 'cli', id: 'x', name: 'x' },
    OLD,
  );
  return url;
}

function start(dataDir: string, name: string): BrainProcess {
  return lab.brain({ dataDir, settings: { harness: `${forge.url}/${name}.git` }, env: lab.trust(forge) });
}

function configured(): string {
  const dataDir = lab.dir('d-');
  writeSecrets(dataDir, { harness: SECRET });
  setupAccess(dataDir, [], ['admin add terminal:alice', 'open terminal:main']);
  return dataDir;
}

before(async () => {
  await lab.start('git', 'openssl');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
});
after(() => lab.close(forge));

describe('an old Harness repository follows the template', { timeout: 240_000 }, () => {
  it('updated silently after the start, used by new threads, without bothering admins', async () => {
    const name = 'acme/old';
    await oldRepo(name);
    const b = start(configured(), name);
    await until(
      () => forge.git(name, ['ls-tree', '-r', '--name-only', 'main']).includes('env/setup.sh'),
      30_000,
      'template',
    );
    await until(() => b.errors.includes('[模板] 已更新'), 30_000, 'the update is complete');
    for (const [path, content] of Object.entries(TEMPLATE.files)) {
      assert.equal(forge.git(name, ['show', `main:${path}`]).trim(), content.trim());
    }
    assert.match(await turn(b, '你好'), /收到「你好」/);
    const sent = lab.mock.requests.map((r) => r.raw ?? '').join('\n');
    assert.match(sent, /What I say in chat overrides this file/);
    assert.match(sent, /write-repo-agents-md/);
    assert.doesNotMatch(
      sent,
      /What the code doesn't show/,
      'the samples for business repositories load only when used',
    );
    assert.doesNotMatch(sent, /OLD-RULE/);
    assert.doesNotMatch(b.output, /私聊 alice/);
    await lab.killBrains();
  });

  it('protected main branch: pushed as a branch, with one private message to admins that a restart does not repeat', async () => {
    const name = 'acme/guarded';
    const hook = join(await oldRepo(name), 'hooks/update');
    writeFileSync(hook, '#!/bin/sh\n[ "$1" != refs/heads/main ]\n');
    chmodSync(hook, 0o755);
    const dataDir = configured();
    const first = start(dataDir, name);
    await first.waitFor(/^\[私聊 alice\] .*模板有更新，等待合并/, 30_000);
    const branch = `team-harness/template-${TEMPLATE.version}`;
    assert.ok(first.output.includes(`更新已推送到分支 ${branch}`), first.output);
    assert.equal(forge.git(name, ['show', 'main:README.md']).trim(), '# 旧的说明');
    assert.equal(forge.git(name, ['show', `${branch}:README.md`]).trim(), TEMPLATE.files['README.md']?.trim());
    await lab.killBrains();
    const again = start(dataDir, name);
    await turn(again, '你好');
    await new Promise((r) => setTimeout(r, 3000));
    assert.doesNotMatch(again.output + again.errors, /私聊 alice|\[模板\]/);
  });
});
