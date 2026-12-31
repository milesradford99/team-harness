// Volcano Engine: requests must be signed, so the official command line runs on the service's side (D-79).

import { tr } from '../../lang/index.ts';
import { builtin, packed } from './builtin.ts';
import { READ_CAMEL, SECRET_CAMEL } from './words.ts';

export const volcengine = builtin({
  category: 'cloud',
  vendor: tr`Volcano Engine`,
  about: tr`Queries monitoring, servers, containers, databases and more with the official command line ve.`,
  start: { name: 've', description: tr`Volcano Engine: monitoring and servers`, resources: 'cloudmonitor ecs' },
  site: 'https://console.volcengine.com/iam/identitymanage/user',
  prepare: [
    tr`Create a separate IAM user with programmatic access only.`,
    tr`Attach read-only policies for the products needed. If changes are needed, grant the matching permissions separately.`,
    tr`Create an Access Key for this user and enter it below.`,
  ],
  caution: tr`The log service (TLS) is not included: it uses another command line that is not built in yet.`,
  fields: [
    { where: 'env', name: 'VOLCENGINE_REGION', label: tr`Default region`, example: 'cn-beijing' },
    { where: 'env', name: 'VOLCENGINE_ACCESS_KEY', label: 'Access Key ID', example: 'AKLT…' },
    { where: 'keys', name: 'VOLCENGINE_SECRET_KEY', label: 'Secret Access Key' },
  ],
  connect: { VOLCENGINE: '*.volcengineapi.com:443' },
  resources: { label: tr`Open products`, example: 'cloudmonitor ecs vke rdsmysqlv2 redis' },
  check: ['sts', 'GetCallerIdentity'],
  cli: {
    command: 've',
    // The checksums match those on the official release page.
    download: packed(
      (p) => `https://github.com/volcengine/volcengine-cli/releases/download/v2.0.9/volcengine-cli_2.0.9_${p}.tar.gz`,
      [
        ['linux-x64', 'linux_amd64', '9cbe89a60c9696946d3d6ec6d7651610ce695e8557f4234b14d62b076af36f93'],
        ['linux-arm64', 'linux_arm64', '2a6af83df4af0e7071d83f6fc69f9c06c871424abfc3bd7a71bf6e39ccc302e7'],
      ],
    ),
    read: READ_CAMEL,
    write: SECRET_CAMEL,
    // Changing identity or address, altering requests, and skipping the mapping of commands to APIs.
    refuse: ['--profile', '--endpoint', '--force', '--header', '--method', '--user-agent'],
  },
});
