// Launcher of the official Alibaba Cloud command line: registers the plugin of the log service in this call's own home
// directory, then runs the command unchanged.
// The query commands of the log service are in an official plugin; both plugin and main program were downloaded and
// checked in advance and must not be installed by the program itself.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { become, find } from './exec.ts';

const PLUGIN = 'aliyun-cli-sls';

const file = find(PLUGIN);
if (file) {
  const dir = join(process.env.HOME ?? '', '.aliyun', 'plugins');
  mkdirSync(dir, { recursive: true });
  const plugin = {
    name: PLUGIN,
    version: '0.11.5',
    path: join(file, '..'),
    productCode: 'Sls',
    type: 'go',
    command: PLUGIN,
  };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ plugins: { [PLUGIN]: plugin } }));
}

const words = process.argv.slice(2);
if (words[0] === 'oss') {
  // Checkpoints go to the current directory by default, which is read-only here; use this call's own home directory.
  if (['cp', 'sync'].includes(words[1] ?? '')) words.push('--checkpoint-dir', join(process.env.HOME ?? '', '.ossutil'));
  // The object storage part ignores the proxy in environment variables and needs it as a parameter.
  const proxy = process.env.HTTPS_PROXY;
  if (proxy && !['help', undefined].includes(words[1])) {
    const { origin, username, password } = new URL(proxy);
    words.push('--proxy-host', origin, '--proxy-user', decodeURIComponent(username));
    words.push('--proxy-pwd', decodeURIComponent(password));
  }
}

become('aliyun', words, {
  ALIBABA_CLOUD_CLI_AI_MODE: '1',
  ALIBABA_CLOUD_CLI_TELEMETRY_DISABLE: '1',
  ALIBABA_CLOUD_CLI_NO_UPDATE_NOTIFIER: '1',
  ALIBABA_CLOUD_ECS_METADATA_DISABLED: 'true',
});
