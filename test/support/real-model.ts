// The shared part of using a real model (npm run demo and demo:play with --real, and test/real/notes.real.ts). It uses
// real model quota, so it runs only when TH_MODEL_KEY is given by hand; the key goes only into secrets.json with 600
// permissions in the data directory, and the model relay on the brain's side adds it to request headers.
// It is never printed, committed or put in the sandbox (INV-01).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RealModel {
  key: string;
  url: string;
  model: string;
  auth: 'x-api-key' | 'bearer';
}

/**
 * Reads the real model's configuration from environment variables and exits without a key. The default is the
 * Anthropic-compatible address of the Ark Agent Plan (D-50).
 */
export function realModelFromEnv(): RealModel {
  const key = process.env.TH_MODEL_KEY;
  if (!key) {
    console.error(
      'TH_MODEL_KEY is not set. The real model is used only when a key is given by hand, because it costs quota.',
    );
    process.exit(2);
  }
  return {
    key,
    url: process.env.TH_MODEL_URL ?? 'https://ark.cn-beijing.volces.com/api/plan',
    model: process.env.TH_MODEL ?? 'deepseek-v4.1-flash',
    auth: process.env.TH_MODEL_AUTH === 'bearer' ? 'bearer' : 'x-api-key',
  };
}

/**
 * The brain's environment: trusts the mock code platform's CA and keeps extra CAs already in the environment (such as a
 * company proxy's), as NODE_EXTRA_CA_CERTS accepts only one file; passes on the proxy settings (only the model relay on
 * the brain's side uses them; processes in the sandbox do not inherit the brain's environment).
 */
export function realBrainEnv(dir: string, forgeCa: string): Record<string, string> {
  let ca = forgeCa;
  const extra = process.env.NODE_EXTRA_CA_CERTS;
  if (extra) {
    ca = join(dir, 'ca-bundle.crt');
    writeFileSync(ca, `${readFileSync(extra, 'utf8')}\n${readFileSync(forgeCa, 'utf8')}`);
  }
  const env: Record<string, string> = { NODE_EXTRA_CA_CERTS: ca };
  for (const k of ['NODE_USE_ENV_PROXY', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  return env;
}
