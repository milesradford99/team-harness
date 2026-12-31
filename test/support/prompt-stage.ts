// Captures the prompts of each agent in a temporary data directory (D-84): with team rules and one repository, in
// direct mode, using the versions fixed for tests and none of the machine's settings.
// Shared by the contract tests and npm run docs:prompts. Changes HOME and PATH of this process.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Captured, rehearse } from '../../src/brain/index.ts';
import {
  createHarnessRepo,
  everyBot,
  Secrets,
  type Settings,
  seedHarness,
  writeSettings,
} from '../../src/config/index.ts';
import { Grants } from '../../src/policy/index.ts';
import { agentPath, antigravityPath } from './agents.ts';

type AgentName = NonNullable<Settings['agent']>;

/** root is an empty temporary directory, deleted by the caller. */
export async function promptStage(root: string, { antigravity = false } = {}) {
  const lab = { dir: (prefix: string) => mkdtempSync(join(root, prefix)) };
  for (const k of Object.keys(process.env))
    if (/^(ANTHROPIC|CLAUDE|GEMINI|GOOGLE|PI)_|^CLAUDECODE$/.test(k)) delete process.env[k];
  const [dataDir, home, harness] = ['d', 'home', 'harness.git'].map((d) => join(root, d)) as [string, string, string];
  mkdirSync(home);
  mkdirSync(dataDir);
  process.env.HOME = home;
  process.env.PATH = [...(antigravity ? [antigravityPath(lab)] : []), agentPath(lab)].join(':');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', harness]);
  const at = { dataDir, url: harness, token: async () => undefined };
  await seedHarness(at, { channel: 'cli', id: 'demo', name: '周明' });
  await createHarnessRepo(at).refresh();
  const db = new DatabaseSync(':memory:');
  new Grants(db, 'cli:demo').register('github', ['acme/order-service'], []);
  const state = { dataDir, db, secrets: new Secrets(dataDir) };
  const settings = (agent: AgentName): Settings => ({ channel: 'terminal', agent, direct: {}, harness });
  return {
    home,
    state,
    /**
     * Saves it as the configuration for the web page to read; the Harness repository in it can only be a URL, so it is
     * left out.
     */
    use: (agent: AgentName) => writeSettings(dataDir, { channel: 'terminal', agent, direct: {} }),
    capture(agent: AgentName): Promise<Captured> {
      const [bot] = everyBot(settings(agent));
      if (!bot) throw new Error('there is no bot');
      return rehearse(state, bot);
    },
    close: () => db.close(),
  };
}
