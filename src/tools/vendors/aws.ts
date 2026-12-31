// AWS: requests must be signed, so the official command line runs on the service's side (D-79).

import { tr } from '../../lang/index.ts';
import { builtin, packed, program } from './builtin.ts';
import { READ_KEBAB, SECRET_KEBAB } from './words.ts';

export const aws = builtin({
  category: 'cloud',
  vendor: tr`AWS`,
  about: tr`Queries CloudWatch logs and metrics, servers, databases and more with the official command line aws.`,
  start: { name: 'aws', description: tr`AWS: logs and monitoring`, resources: 'logs cloudwatch' },
  site: 'https://console.aws.amazon.com/iam/home#/users',
  prepare: [
    tr`Create a separate IAM user without console access.`,
    tr`Attach read-only policies, for example \`CloudWatchReadOnlyAccess\`. \`ReadOnlyAccess\` is not recommended, because it can also read business data in object storage and databases.`,
    tr`Create an access key for this user and enter it below.`,
  ],
  program: program('../builtin/aws.ts'),
  fields: [
    { where: 'env', name: 'AWS_REGION', label: tr`Default AWS region`, example: 'ap-southeast-1' },
    { where: 'env', name: 'AWS_ACCESS_KEY_ID', label: 'Access Key ID', example: 'AKIA…' },
    { where: 'keys', name: 'AWS_SECRET_ACCESS_KEY', label: 'Secret Access Key' },
  ],
  connect: { AWS: '*.amazonaws.com:443', AWS_CN: '*.amazonaws.com.cn:443' },
  resources: { label: tr`Open services`, example: 'logs cloudwatch ec2 rds ecs' },
  check: ['sts', 'get-caller-identity'],
  cli: {
    command: 'aws',
    // The archives behind these checksums were verified with the official public key (FB5D B77F D5C1 18B8 0511 ADA8
    // A631 0ACC 4672 475C).
    download: packed(
      (arch) => `https://awscli.amazonaws.com/awscli-exe-linux-${arch}-2.44.8.zip`,
      [
        ['linux-x64', 'x86_64', '26bcf80dd4a42ea441b4d0e6a993bc517814e4aa2af56d9b943996148cbeae32'],
        ['linux-arm64', 'aarch64', '6310548fa94e90bfa2a789495d841076a5997ae484ede67dca89c7e649a8e348'],
      ],
      'aws/dist',
    ),
    read: [
      ...READ_KEBAB,
      ...['help', '* help', '* * help', '* batch-get-*', '* lookup-*'],
      // Logs: a query is started first and its results fetched later; neither starting nor stopping changes anything.
      ...['logs filter-log-events', 'logs tail', 'logs start-query', 'logs stop-query'],
      ...['s3 ls', 'dynamodb query', 'dynamodb scan'],
    ],
    // The parameter store often holds passwords.
    write: [...SECRET_KEBAB, 'ssm get-parameter*'],
    // Changing identity or address and skipping certificate checks; --debug prints the authorization headers of
    // requests; --cli-input-* can hide other parameters in a file.
    refuse:
      '--profile --endpoint-url --no-verify-ssl --ca-bundle --no-sign-request --debug --cli-input-json --cli-input-yaml'.split(
        ' ',
      ),
  },
});
