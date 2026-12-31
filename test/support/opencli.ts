// Fake OpenCLI (D-93): puts two fake packages at the fixed location, with the main program given by the test. It must
// find its dependency, which proves the launcher was put together correctly.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTINS } from '../../src/tools/index.ts';

export function placeOpencli(dataDir: string, main: string) {
  const all = BUILTINS.opencli?.cli?.download?.['linux-x64'] ?? [];
  for (const p of all) mkdirSync(join(dataDir, 'programs', p.sha256, 'package'), { recursive: true });
  const put = (name: string, files: Record<string, string>) => {
    const p = all.find((x) => x.url.includes(`/${name}/-/`));
    assert.ok(p, name);
    const at = join(dataDir, 'programs', p.sha256, 'package');
    writeFileSync(join(at, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }));
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(at, f, '..'), { recursive: true });
      writeFileSync(join(at, f), text);
    }
  };
  put('ws', { 'index.js': "export default '依赖找到了'" });
  put('@jackwener/opencli', { 'dist/src/main.js': main });
}
