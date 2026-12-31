// Tencent Cloud: requests must be signed, so the official command line runs on the service's side (D-79).

import { tr } from '../../lang/index.ts';
import { builtin, program } from './builtin.ts';
import { READ_CAMEL, SECRET_CAMEL } from './words.ts';

/**
 * Officially it is only published as Python packages: it and each dependency are fixed here, and pip does not run on
 * the machine.
 */
const WHEELS: [path: string, sha256: string][] = [
  [
    'd7/44/e4ff2c8266f741e6c3587469247bf771cfaade7e0d04aac1f33366ba7e97/tccli-3.1.227.1-py2.py3-none-any.whl',
    '7ee5cbbabcd4200abfbb776b9179c4111c0869fc304c2a6b1cc36478eabf3695',
  ],
  [
    '37/23/fa480cabafb4380b2b86cfb116667ae6ad99472fa33ea1a1aba0f673384d/tencentcloud_sdk_python-3.1.233-py2.py3-none-any.whl',
    '652b0dc5d82b565148559d2288a72ee0e585a72a72085174a6e843c4038924c6',
  ],
  [
    'b7/ce/149a00dd41f10bc29e5921b496af8b574d8413afcd5e30dfa0ed46c2cc5e/six-1.17.0-py2.py3-none-any.whl',
    '4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274',
  ],
  [
    '14/2f/967ba146e6d58cf6a652da73885f52fc68001525b4197effc174321d70b4/jmespath-1.1.0-py3-none-any.whl',
    'a5663118de4908c91729bea0acadca56526eb2698e83de10cd116ae0f4e97c64',
  ],
  [
    'a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl',
    '2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0',
  ],
  [
    '2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl',
    '12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435',
  ],
  [
    '6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl',
    '7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f',
  ],
  [
    '30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl',
    '31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4',
  ],
  [
    'd2/0d/07ab8eb9b7015274353eac2add4067bde1ab1b51912bbae505392905eedd/charset_normalizer-3.5.3-py3-none-any.whl',
    '96e268b0cbda016ac519513294fcd17032264085b600abaac58b93049477e132',
  ],
];
const all = WHEELS.map(([path, sha256]) => ({ url: `https://files.pythonhosted.org/packages/${path}`, sha256 }));

export const tencent = builtin({
  category: 'cloud',
  vendor: tr`Tencent Cloud`,
  about: tr`Queries logs, monitoring, servers, databases and more with the official command line tccli.`,
  start: { name: 'tccli', description: tr`Tencent Cloud: logs and monitoring`, resources: 'cls monitor' },
  site: 'https://console.cloud.tencent.com/cam',
  prepare: [
    tr`Create a separate sub-user with only programmatic access.`,
    tr`Attach read-only policies, for example \`QcloudCLSReadOnlyAccess\` and \`QcloudMonitorReadOnlyAccess\`. If changes are needed, grant the matching permissions separately.`,
    tr`Create an API key for this user and enter it below.`,
    tr`Make sure Python 3.10 or later is installed on the machine running the service.`,
  ],
  caution: tr`Commands of object storage (COS) are not included.`,
  program: program('../builtin/tccli.ts'),
  fields: [
    { where: 'env', name: 'TENCENTCLOUD_REGION', label: tr`Default region`, example: 'ap-guangzhou' },
    { where: 'env', name: 'TENCENTCLOUD_SECRET_ID', label: 'SecretId', example: 'AKID…' },
    { where: 'keys', name: 'TENCENTCLOUD_SECRET_KEY', label: 'SecretKey' },
  ],
  connect: { TENCENT: '*.tencentcloudapi.com:443' },
  resources: { label: tr`Open products`, example: 'cls monitor cvm cdb redis' },
  check: ['sts', 'GetCallerIdentity'],
  cli: {
    command: 'tccli',
    download: { 'linux-x64': all, 'linux-arm64': all },
    read: [...READ_CAMEL, 'help', '* help', '* * help'],
    write: SECRET_CAMEL,
    // Global parameters that change identity, address or proxy, taken from "Common parameters" in the official
    // documentation.
    refuse: (
      '--profile --secretId --secretKey --token --role-arn --role-session-name --use-cvm-role ' +
      '--endpoint --https-proxy --cli-input-json'
    ).split(' '),
  },
});
