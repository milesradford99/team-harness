// Alibaba Cloud: requests must be signed, so the official command line runs on the service's side (D-79).

import { tr } from '../../lang/index.ts';
import { builtin, program } from './builtin.ts';
import { READ_CAMEL, READ_KEBAB, SECRET_CAMEL, SECRET_KEBAB } from './words.ts';

const LINUX = 'https://aliyuncli.alicdn.com/aliyun-cli-linux-3.7.4';
const SLS = 'https://aliyuncli.alicdn.com/plugins/pkgs/aliyun-cli-sls/0.11.5/aliyun-cli-sls';

/** aliyun, the command line of Alibaba Cloud, with the plugin of the log service. */
export const aliyun = builtin({
  category: 'cloud',
  vendor: tr`Alibaba Cloud`,
  about: tr`Queries logs, monitoring, servers, databases and more with the official command line aliyun.`,
  start: { name: 'aliyun', description: tr`Alibaba Cloud: logs and monitoring`, resources: 'sls cms' },
  site: 'https://ram.console.aliyun.com/users',
  prepare: [
    tr`Create a separate RAM user with only OpenAPI access.`,
    tr`Grant read-only permissions, for example \`AliyunLogReadOnlyAccess\` and \`AliyunCloudMonitorReadOnlyAccess\`. If changes are needed, grant the matching permissions separately.`,
    tr`Create an AccessKey for this user and enter it below.`,
  ],
  program: program('../builtin/aliyun.ts'),
  fields: [
    { where: 'env', name: 'ALIBABA_CLOUD_REGION_ID', label: tr`Default region`, example: 'cn-hangzhou' },
    { where: 'env', name: 'ALIBABA_CLOUD_ACCESS_KEY_ID', label: 'AccessKey ID', example: 'LTAI5t…' },
    { where: 'keys', name: 'ALIBABA_CLOUD_ACCESS_KEY_SECRET', label: 'AccessKey Secret' },
  ],
  connect: { ALIYUN: '*.aliyuncs.com:443' },
  resources: { label: tr`Open products`, example: 'sls cms ecs rds slb' },
  check: ['sts', 'GetCallerIdentity'],
  // Versions and checksums are fixed; change them here to upgrade. The checksums come from SHASUMS256 on the official
  // release page and from the plugin index.
  cli: {
    command: 'aliyun',
    download: {
      'linux-x64': [
        { url: `${LINUX}-amd64.tgz`, sha256: 'da24b6b879159baccd842c4a17bee17f4b11c8d7e189facfce568c3873138f5c' },
        {
          url: `${SLS}-linux-amd64.tar.gz`,
          sha256: '9796e1de251be1a19e876979fd60284862e30022f401e66552dead484029a578',
        },
      ],
      'linux-arm64': [
        { url: `${LINUX}-arm64.tgz`, sha256: 'fe5f46d6e628193aaf1fc203c26a18759559ed08c46c9c009d1c1c661200b42e' },
        {
          url: `${SLS}-linux-arm64.tar.gz`,
          sha256: '78a11190aa38f1aab096786b792f2aa1f3a9514dc696312315448f0796072e07',
        },
      ],
    },
    // Three styles: `ecs DescribeInstances`, `sls get-logs`, `cs GET /clusters`; the log service also has commands
    // grouped by object.
    read: [
      ...READ_CAMEL,
      ...READ_KEBAB,
      '* GET',
      ...['sls query', 'sls histogram', 'sls logs context', 'sls promql'],
      ...['project', 'logstore', 'index', 'alert', 'saved-search', 'dashboard', 'metric-store', 'store-view'].flatMap(
        (of) => [`sls ${of} get`, `sls ${of} list`],
      ),
    ],
    write: [...SECRET_CAMEL, ...SECRET_KEBAB, '* GET *user_config*', '* GET *token*'],
    // Parameters that change identity or address, read local files, or get around the mapping of commands to APIs.
    // Taken from config/flags.go and openapi/flags.go of the official source.
    refuse: (
      '-p -e --profile --mode --access-key-id --access-key-secret --sts-token --sts-region --sts-endpoint --ram-role-name ' +
      '--ram-role-arn --role-session-name --external-id --source-profile --private-key --key-pair-name ' +
      '--config-path --process-command --oidc-provider-arn --oidc-token-value --oidc-token-file --sso-session ' +
      '--cloud-sso-sign-in-url --cloud-sso-access-config --cloud-sso-account-id --external-account-type ' +
      '--auto-plugin-install --auto-plugin-install-enable-pre --bearer-token --bearer-token-header-key --endpoint ' +
      '--endpoint-type --insecure --skip-secure-verify --force --header --body-file --cli-input-json --roa --method --log-level'
    ).split(' '),
  },
});
