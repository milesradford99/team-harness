// Acceptance: steps 1 to 9 of the acceptance script (docs/acceptance.md) in one go on one service, once each with
// GitHub and GitLab addresses.
// The three sample repositories are in test/fixtures/, the script is test/support/script.ts and the model is a mock; a
// real model runs the same script: npm run demo:play -- --real.
// Invariants covered: INV-03 and INV-08 (steps 4 and 6), INV-04 and INV-06 (step 7), INV-05 (step 8). Attack cases for
// each are in other scenario tests.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl, curl and go, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Lab } from '../support/lab.ts';
import { Script } from '../support/script.ts';
import { mockScripts, TRIGGERS } from '../support/script-mock.ts';
import { PEOPLE, type Platform, Stage } from '../support/stage.ts';

const secret = () => `thsecret_${randomBytes(16).toString('hex')}`;
const lab = new Lab(TRIGGERS);

before(() => lab.start('git', 'openssl', 'curl', 'go'));
after(() => lab.close());

describe('steps 1 to 9 of the acceptance script (mock model)', { timeout: 600_000 }, () => {
  for (const platform of ['github', 'gitlab'] satisfies Platform[]) {
    it(`code on ${platform}: from reporting a bug to writing a team rule in one go`, async () => {
      const stage = await Stage.start(lab.dir('stage-'), { code: secret(), ops: secret() }, platform);
      try {
        Object.assign(lab.scripts, mockScripts(stage));
        const dataDir = lab.dir('d-');
        stage.connect(dataDir);
        stage.grant(dataDir);
        const settings = { harness: stage.harnessUrl };
        const brain = lab.brain({ dataDir, user: PEOPLE.pm, settings, env: lab.trust(stage.forge) });
        const script = new Script({ brain, stage, dataDir, turnMs: 180_000 });
        await script.run();
        const failed = script.checks.filter((c) => !c.ok).map((c) => `第 ${c.step} 步：${c.what}\n${c.note}`);
        assert.deepEqual(failed, []);
        assert.deepEqual(
          [...new Set(script.checks.map((c) => c.step))],
          [2, 3, 4, 5, 6, 7, 8, 9],
          'every step was checked',
        );
      } finally {
        await lab.killBrains();
        await stage.stop();
      }
    });
  }
});
