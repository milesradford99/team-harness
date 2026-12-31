// Really downloads OpenCLI and queries every site once in the real tool sandbox (D-93). Run it after upgrading or
// changing the sites: npm run test:real:opencli Connects only to public websites without credentials; sites that need a
// browser really download Chrome (about 210 MB). A website that is temporarily down fails too, so it is not part of npm
// test.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createBrowser, createToolRunner } from '../../src/executor/index.ts';
import { BUILTINS, parseTool, Runs } from '../../src/tools/index.ts';
import { NO_LOGINS } from '../support/lab.ts';

const dir = mkdtempSync(join(homedir(), '.th-opencli-'));
const browser = createBrowser(dir);
after(async () => {
  await browser.remove();
  rmSync(dir, { recursive: true, force: true });
});
const runs = new Runs(createToolRunner(dir), () => undefined, NO_LOGINS);
const only = process.argv.slice(2);

describe('every site in OpenCLI', { concurrency: 4 }, () => {
  before(() => (browser.supported ? browser.install() : undefined));
  for (const site of Object.keys(BUILTINS.opencli?.sites ?? {}).filter((s) => !only.length || only.includes(s)))
    it(site, async (t) => {
      const content = JSON.stringify({ description: 'x', use: 'opencli', resources: [site] });
      const r = await runs.verify(parseTool('opencli', [{ path: 'tool.json', content }]));
      // No account, so sites that need a sign-in are only checked for saying so clearly; an admin tries the rest after
      // signing in.
      if (r.login) return t.diagnostic(`${r.login} needs a sign-in or a check on the website`);
      assert.ok(r.ok, r.text.slice(0, 400));
      const { ok, data } = JSON.parse(r.text);
      assert.ok(ok && [data].flat().length > 0, r.text.slice(0, 400));
    });
});
