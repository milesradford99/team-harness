// Decides the language of this process and passes it on in the environment (D-123). cli.ts imports it before anything
// else: text at the top level of the other files is translated as soon as they are loaded. So this only uses Node.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_DATA_DIR } from './data-dir.ts';

function dataDir(): string {
  const words = process.argv.slice(2);
  const at = words.findIndex((w) => /^--data-dir(=|$)/.test(w));
  return (at < 0 ? undefined : (words[at]?.split('=')[1] ?? words[at + 1])) ?? DEFAULT_DATA_DIR;
}

/** Installations from before there was a choice are Chinese. A file that cannot be read is reported later on. */
function configured(): unknown {
  try {
    const { language = 'zh' } = JSON.parse(readFileSync(join(dataDir(), 'config.json'), 'utf8'));
    return language;
  } catch {
    return undefined;
  }
}

const system = () => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh') ? 'zh' : 'en');

process.env.TEAM_HARNESS_LANGUAGE = String(configured() ?? process.env.TEAM_HARNESS_LANGUAGE ?? system());
