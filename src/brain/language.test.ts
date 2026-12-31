// Which language this process uses: the configuration first, then the environment variable, then the system language
// (D-123).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'th-language-'));
after(() => rmSync(root, { recursive: true, force: true }));

const PROGRAM = `await import(${JSON.stringify(new URL('./language.ts', import.meta.url).href)});
console.log(process.env.TEAM_HARNESS_LANGUAGE);`;

function chosen(o: { config?: string; env?: string; system?: string; how?: (dir: string) => string[] }) {
  const dir = mkdtempSync(join(root, 'd-'));
  if (o.config) writeFileSync(join(dir, 'config.json'), o.config);
  const args = ['--input-type=module', '-e', PROGRAM, '--', 'cli', ...(o.how?.(dir) ?? ['--data-dir', dir])];
  const env = { PATH: process.env.PATH, LC_ALL: o.system ?? 'en_US.UTF-8', HOME: dir };
  return spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...env, ...(o.env ? { TEAM_HARNESS_LANGUAGE: o.env } : {}) },
  }).stdout.trim();
}

it('the configuration comes first; an old configuration without this setting means Chinese', () => {
  assert.equal(chosen({ config: '{"language":"en"}', env: 'zh', system: 'zh_CN.UTF-8' }), 'en');
  assert.equal(chosen({ config: '{"channel":"terminal"}', env: 'en' }), 'zh');
  assert.equal(chosen({ config: '{"language":"en"}', env: 'zh', how: (d) => [`--data-dir=${d}`] }), 'en');
});

it('no configuration yet: the environment variable first, then the system language', () => {
  assert.equal(chosen({ env: 'en', system: 'zh_CN.UTF-8' }), 'en');
  assert.equal(chosen({ system: 'zh_CN.UTF-8' }), 'zh');
  assert.equal(chosen({ system: 'zh_TW.UTF-8' }), 'zh');
  assert.equal(chosen({ system: 'de_DE.UTF-8' }), 'en');
  assert.equal(chosen({ system: 'C' }), 'en');
});
