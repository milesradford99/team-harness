// Shared by npm run demo and npm run demo:play: sets the stage for the script, picks a mock or real model, and deletes
// everything on exit.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../../src/config/index.ts';
import { skipDefaultSetup } from './brain.ts';
import { say } from './demo-words.ts';
import { writeSecrets } from './lab.ts';
import { MockModel } from './mock-model.ts';
import { realBrainEnv, realModelFromEnv } from './real-model.ts';
import { mockScripts, TRIGGERS } from './script-mock.ts';
import { type Platform, Stage } from './stage.ts';

export interface DemoOptions {
  /** A real model with TH_MODEL_KEY, which costs money. */
  real: boolean;
  platform: Platform;
}

export interface Demo {
  stage: Stage;
  dataDir: string;
  modelUrl: string;
  /** The model's name, for printing and recording results. */
  model: string;
  settings: Partial<Settings>;
  /** The service's environment: trusts the mock code platform's certificate, plus a proxy for a real model. */
  env: Record<string, string>;
  close(): Promise<void>;
}

const MISSING = ['git', 'openssl', 'curl', 'rg', 'go', 'bwrap', 'socat'];

export async function openDemo({ real, platform }: DemoOptions): Promise<Demo> {
  if (process.getuid?.() === 0) throw new Error(say`不能以 root 运行：Claude Code 在 root 下拒绝 bypass。`);
  for (const bin of MISSING) {
    try {
      execFileSync('which', [bin], { stdio: 'ignore' });
    } catch {
      throw new Error(
        say`缺少 ${bin}，请先安装。Go 用来运行 payment-service 的测试，其余的见 docs/guides/install.md。`,
      );
    }
  }
  const m = real ? realModelFromEnv() : undefined;
  // The path of the data directory cannot be too long (src/brain/state.ts).
  const root = mkdtempSync(join(homedir(), '.th-demo-'));
  const token = () => `demo_${randomBytes(12).toString('hex')}`;
  const stage = await Stage.start(join(root, 'stage'), { code: token(), ops: token() }, platform);
  const dataDir = join(root, 'd');
  mkdirSync(dataDir);
  skipDefaultSetup(dataDir);
  stage.connect(dataDir);
  const mock = m ? undefined : new MockModel(mockScripts(stage), TRIGGERS);
  const modelUrl = m?.url ?? ((await mock?.start()) as string);
  if (m) writeSecrets(dataDir, { model: m.key });
  return {
    stage,
    dataDir,
    modelUrl,
    model: m?.model ?? say`模拟模型`,
    settings: {
      harness: stage.harnessUrl,
      ...(m
        ? {
            accounts: { model: { type: 'key' as const, name: say`真实服务`, url: m.url, auth: m.auth } },
            model: { account: 'model', name: m.model },
          }
        : {}),
    },
    env: m ? realBrainEnv(root, stage.forge.caFile) : { NODE_EXTRA_CA_CERTS: stage.forge.caFile },
    async close() {
      await mock?.stop();
      await stage.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export const platformOf = (name: string | undefined): Platform => {
  if (name === 'github' || name === 'gitlab') return name;
  throw new Error(say`--platform 应为 github 或 gitlab。`);
};
