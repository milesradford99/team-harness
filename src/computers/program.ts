// The files of the connector: connector/ and a few modules both sides share, sent to the computer as they are by the
// service, so its version is always the same as the service's.
// They are laid out as in the source, with the texts of this module next to them, and run in the language of the
// service.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { language } from '../lang/index.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
/** It is .ts when run directly from source and .js in an installed package. */
const EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const SHARED = ['frames', 'link', 'certificate'];

export interface Program {
  version: string;
  /** Relative path → content. */
  files: Record<string, string>;
}

export function connectorProgram(): Program {
  const own = readdirSync(join(HERE, 'connector')).filter((f) => f.endsWith(EXT) && !f.endsWith(`.test${EXT}`));
  const names = [
    ...[...SHARED.map((n) => `${n}${EXT}`), ...own.map((n) => `connector/${n}`)].map((n) => `computers/${n}`),
    ...[`index${EXT}`, `text${EXT}`, 'zh/computers.json'].map((n) => `lang/${n}`),
  ].sort();
  const files: Record<string, string> = Object.fromEntries(
    names.map((n) => [n, readFileSync(join(HERE, '..', n), 'utf8')]),
  );
  // The file that starts it always has the same name, so the start script on the computer stays the same.
  files['start.mjs'] =
    `process.env.TEAM_HARNESS_LANGUAGE = '${language}';\nawait import('./computers/connector/main${EXT}');\n`;
  files['package.json'] = '{"type":"module"}';
  const version = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12);
  files['version.json'] = JSON.stringify(version);
  return { version, files };
}
