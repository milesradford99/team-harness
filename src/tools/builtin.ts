// Built-in vendors (D-79): the manifest says `use` and only fills in where to connect and which credential to use. To
// add one, write a file in vendors/ and register it here.
import { realpathSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aliyun } from './vendors/aliyun.ts';
import { aws } from './vendors/aws.ts';
import { type Builtin, program } from './vendors/builtin.ts';
import { mysql, postgres } from './vendors/database.ts';
import { notion } from './vendors/notion.ts';
import { opencli } from './vendors/opencli.ts';
import { slack } from './vendors/slack.ts';
import { tencent } from './vendors/tencent.ts';
import { volcengine } from './vendors/volcengine.ts';

export type { Builtin, BuiltinField } from './vendors/builtin.ts';

export const BUILTINS: Record<string, Builtin> = {
  slack,
  notion,
  aliyun,
  aws,
  tencent,
  volcengine,
  postgres,
  mysql,
  opencli,
};

/** The program that connects to MCP services. */
export const MCP_BRIDGE = program('../builtin/mcp.ts');

/**
 * What the platform's own programs need to read: themselves, the texts in the language of the service, the packages
 * they use, and the package.json saying that these .js files are ES modules.
 */
export function platformFiles(): string[] {
  const own = dirname(MCP_BRIDGE);
  const texts = fileURLToPath(new URL('../lang', import.meta.url));
  const packages = ['pg', 'mysql2', 'undici', '@modelcontextprotocol/sdk/client/index.js'].map((p) => {
    const file = fileURLToPath(import.meta.resolve(p));
    return file.slice(0, file.lastIndexOf(`${sep}node_modules${sep}`) + `${sep}node_modules`.length);
  });
  const manifest = fileURLToPath(new URL('../../package.json', import.meta.url));
  return [...new Set([own, texts, ...packages, manifest].map((p) => realpathSync(p)))];
}
