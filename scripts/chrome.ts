// Upgrades the Chrome used for website logins (D-93): downloads both architectures of a version and writes the
// checksums to browser-chrome.ts.
//   npm run chrome -- 160.0.8200.10
// Stable versions are listed at https://googlechromelabs.github.io/chrome-for-testing/ . Run npm run test:real:opencli afterwards.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './governance/lib.ts';

const FILE = join(ROOT, 'src/executor/browser-chrome.ts');
const version = process.argv[2] ?? '';
if (!/^\d+(?:\.\d+){3}$/.test(version)) throw new Error('Usage: npm run chrome -- <version, such as 160.0.8200.10>');
let text = readFileSync(FILE, 'utf8').replace(/CHROME_VERSION = '[^']+'/, `CHROME_VERSION = '${version}'`);
for (const name of ['linux64', 'linux-arm64']) {
  const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${name}/chrome-${name}.zip`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cannot download ${url}: HTTP ${res.status}`);
  const sha256 = createHash('sha256')
    .update(Buffer.from(await res.arrayBuffer()))
    .digest('hex');
  text = text.replace(new RegExp(`\\['${name}', '[0-9a-f]{64}'\\]`), `['${name}', '${sha256}']`);
  console.log(`${name}：${sha256}`);
}
writeFileSync(FILE, text);
