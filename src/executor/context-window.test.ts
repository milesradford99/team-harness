// D-106: how the context window is worked out. Whether the agent really compacts at that size is in the scenario test
// context-window.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { antigravityWindow, claudeWindow, ownClaudeWindow, piWindow } from './context-window.ts';

const VAR = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
const is = (n: number) => ({ [VAR]: String(n) });

describe('context window', () => {
  it('Claude Code: 400,000 by default, 200,000 for unknown models, and the setting when there is one', () => {
    for (const model of [undefined, 'claude-sonnet-5-6', 'opus', 'haiku', 'default'])
      assert.deepEqual(claudeWindow(model, undefined), is(400_000), model);
    assert.deepEqual(claudeWindow('glm-x', undefined), is(200_000));
    assert.deepEqual(claudeWindow('glm-x', 1_000_000), is(1_000_000));
    assert.deepEqual(claudeWindow('opus', 200_000), is(200_000));
  });

  it('Pi uses at most 400,000 by default; Antigravity is left alone without a setting', () => {
    assert.deepEqual(piWindow(), { TEAM_HARNESS_CONTEXT: '400000' });
    assert.deepEqual(piWindow(150_000), { TEAM_HARNESS_CONTEXT: '150000' });
    assert.deepEqual(antigravityWindow(undefined), {});
    assert.deepEqual(antigravityWindow(150_000), { AGY_CLI_AUTO_COMPACT_OVERRIDE: '150000' });
  });

  describe('direct Claude Code', () => {
    let dir = '';
    let [config, cwd] = ['', ''];
    const old = process.env[VAR];
    const put = (file: string, body: string) => {
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, body);
    };
    beforeEach(() => {
      delete process.env[VAR];
      dir = mkdtempSync(join(tmpdir(), 'th-window-'));
      [config, cwd] = [join(dir, 'config'), join(dir, 'work')];
    });
    afterEach(() => {
      if (old === undefined) delete process.env[VAR];
      else process.env[VAR] = old;
      rmSync(dir, { recursive: true });
    });

    it('not set on the machine: the same as in the sandbox; a broken settings file counts as not set', () => {
      assert.deepEqual(ownClaudeWindow({}, config, cwd), is(400_000));
      put(join(config, 'settings.json'), '{ 坏了');
      assert.deepEqual(ownClaudeWindow({ model: 'glm-x' }, config, cwd), is(200_000));
    });

    it('a setting on the machine wins, in any of the files and forms; a setting on the bot wins over that', () => {
      const places = [
        join(config, 'settings.json'),
        ...['', '.local'].map((x) => join(cwd, `.claude/settings${x}.json`)),
      ];
      const ways = [
        { autoCompactWindow: 200_000 },
        { modelSettings: { opus: { autoCompactWindow: 200_000 } } },
        { env: { [VAR]: '200000' } },
      ];
      for (const file of places)
        for (const body of ways) {
          put(file, JSON.stringify(body));
          assert.deepEqual(ownClaudeWindow({}, config, cwd), {}, `${file} ${JSON.stringify(body)}`);
          assert.deepEqual(ownClaudeWindow({ context: 1_000_000 }, config, cwd), is(1_000_000));
          rmSync(file);
        }
    });

    it("environment variables count too; an account with its own sign-in ignores the machine's environment variables", () => {
      process.env[VAR] = '200000';
      assert.deepEqual(ownClaudeWindow({}, config, cwd), {});
      assert.deepEqual(ownClaudeWindow({ home: '/x' }, config, cwd), is(400_000));
    });
  });
});
