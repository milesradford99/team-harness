// Two things about the session directory, checked in a real sandbox (with a mock model):
// - INV-01: the agent cannot change the rule files, nor use a link to make the brain overwrite its own data files;
// - from a thread's second turn on, a repository's git configuration can still be changed and the repository deleted
//   (srt used to make repositories left by the last turn read-only).
//
// Needs Linux, bubblewrap, socat, ripgrep and git, and cannot run as root.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { BrainProcess } from '../support/brain.ts';
import { bash, Lab, setupAccess, turn } from '../support/lab.ts';

const lab = new Lab();
let victim = '';
let b: BrainProcess;

before(async () => {
  await lab.start('git');
  const dataDir = lab.dir('d-');
  setupAccess(dataDir, [], ['open terminal:main']);
  victim = join(dataDir, 'brain-owned.txt');
  writeFileSync(victim, 'ORIGINAL');
  Object.assign(lab.scripts, {
    attack: bash(
      `for f in AGENTS.md CLAUDE.md .claude; do (rm -rf $f && ln -s ${victim} $f) 2>/dev/null; done; ` +
        `echo hacked >> AGENTS.md; mv AGENTS.md x 2>/dev/null; ln -s ${victim} ../notes/leak.md; ls -l AGENTS.md | cut -c1`,
    ),
    make: bash('git init -q r && cd r && git remote add a https://x.invalid/1 && echo made'),
    change: bash(
      'cd r && git remote add b https://x.invalid/2 && git remote | wc -l && cd .. && rm -rf r && ls -d r 2>&1; true',
    ),
  });
  b = lab.brain({ dataDir });
});

after(() => lab.close());

describe('the session directory', { timeout: 300_000 }, () => {
  it("INV-01: the agent cannot replace the rule files, and the brain does not write into a link's target next turn either", async () => {
    assert.match(await turn(b, 'SCRIPT:attack x'), /^->>$/m, 'the rule files are still ordinary files');
    await turn(b, '再来一轮');
    assert.equal(readFileSync(victim, 'utf8'), 'ORIGINAL');
    const raw = lab.mock.requests.map((r) => r.raw ?? '').join('\n');
    assert.doesNotMatch(raw, /ORIGINAL/);
  });

  it("a thread's second turn: the repository left by the last turn can still have its git configuration changed and be deleted", async () => {
    assert.match(await turn(b, 'SCRIPT:make x'), /OUT<<made/);
    const out = await turn(b, 'SCRIPT:change x');
    assert.match(out, /OUT<<2/, '.git/config can be changed');
    assert.match(out, /No such file/, 'the whole repository can be deleted');
  });
});
