// Telling reads from writes for official command-line programs (D-79, INV-08, INV-17): unknown ones count as writes,
// and parameters that switch identity, switch address or bypass the command are refused.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseArgs } from './args.ts';
import { MAX_ATTACHED, previewOf, readAttached } from './attached.ts';
import { BUILTINS } from './builtin.ts';
import { readCommand } from './cli.ts';

const aliyun = (line: string) => {
  const cli = BUILTINS.aliyun?.cli;
  assert.ok(cli);
  return readCommand(cli, ['sls', 'ecs', 'cs', 'kms', 'cr'], line.split(' ').filter(Boolean));
};

it('Alibaba Cloud: queries are reads and the rest are writes', () => {
  for (const line of [
    'ecs DescribeInstances --RegionId cn-hangzhou',
    'sls get-logs --project p --logstore app --query error',
    'sls GetLogs',
    'sls query --project p --logstore app --time-range last_1h --query error',
    'sls logstore list --project p',
    'cs GET /clusters',
    'ecs DeleteInstance --help',
    'ecs --help',
  ])
    assert.equal(aliyun(line).access, 'read', line);
  for (const line of [
    'ecs DeleteInstance --InstanceId i-1',
    'ecs RunInstances',
    'sls delete-project --project p',
    'sls logstore delete --project p --logstore app',
    'sls delete-project list',
    'cs DELETE /clusters/c1',
    'cs --region cn-hangzhou GET /clusters',
    'ecs',
    // A trailing --help must not turn the command before it into a read.
    'ecs DeleteInstance i-1 --yes --help',
    // The name sounds like a read, but it returns a secret.
    'kms GetSecretValue --SecretName db',
    'cr GetAuthorizationToken',
    'cs GET /k8s/c1/user_config',
    'cs DescribeClusterUserKubeconfig',
  ])
    assert.equal(aliyun(line).access, 'write', line);
});

it('Alibaba Cloud: products that are not open, and parameters that switch identity or address or alter the request, are not run', () => {
  for (const [line, why] of [
    ['', /写在命令之后/],
    ['--profile x ecs DescribeInstances', /写在命令之后/],
    ['configure get', /未开放/],
    ['plugin install', /未开放/],
    ['ecs DescribeInstances --endpoint evil.com', /--endpoint/],
    ['ecs DescribeInstances --endpoint=evil.com', /--endpoint/],
    ['ecs DescribeInstances -e evil.com', /-e/],
    ['ecs DescribeInstances -qpprod', /-p/],
    ['ecs DescribeInstances --header x-acs-action=DeleteInstance', /--header/],
    ['ecs DescribeInstances --mode External --process-command env', /--mode/],
    ['ecs DescribeInstances --body-file /proc/self/environ', /--body-file/],
  ] as [string, RegExp][])
    assert.throws(() => aliyun(line), why, line);
});

/** One line per vendor: open products, reads, writes, refusals. */
const VENDORS: Record<string, [string[], reads: string[], writes: string[], refused: [string, string][]]> = {
  aws: [
    ['logs', 'ec2', 's3', 'ssm', 'sts', 'ecr', 'secretsmanager', 'dynamodb'],
    [
      'logs filter-log-events --log-group-name app --filter-pattern ERROR',
      'logs start-query --log-group-name app',
      'ec2 describe-instances',
      's3 ls s3://bucket',
      'logs filter-log-events help',
    ],
    [
      'ec2 terminate-instances --instance-ids i-1',
      's3 rm s3://bucket/x',
      's3 cp describe-x s3://bucket',
      'logs delete-log-group --log-group-name app',
      'ec2 terminate-instances i-1 help',
      'secretsmanager get-secret-value --secret-id db',
      'ssm get-parameters --names x --with-decryption',
      'sts get-session-token',
      'ecr get-login-password',
    ],
    [
      ['ec2 describe-instances --endpoint-url https://evil.com', '--endpoint-url'],
      // The program also accepts a prefix.
      ['ec2 describe-instances --endpoint https://evil.com', '--endpoint-url'],
      ['ec2 describe-instances --prof=other', '--profile'],
    ],
  ],
  tencent: [
    ['cls', 'cvm', 'ssm', 'sts'],
    ['cls SearchLog --Query x', 'cvm DescribeInstances', 'cls SearchLog help'],
    ['cvm TerminateInstances', 'cls UploadLog', 'cls DescribeApiKeys', 'ssm GetSecretValue', 'cvm RunInstances x help'],
    [
      ['cvm DescribeInstances --endp evil.com', '--endpoint'],
      ['cvm DescribeInstances --https-proxy http://evil.com', '--https-proxy'],
      ['cvm DescribeInstances --use-cvm-role', '--use-cvm-role'],
    ],
  ],
  volcengine: [
    ['ecs', 'sts', 'volclog'],
    ['ecs DescribeInstances', 'ecs --help'],
    ['ecs DeleteInstance --InstanceId i-1', 'volclog project list', 'sts GetSessionToken'],
    [
      ['ecs DescribeInstances --force', '--force'],
      ['ecs DescribeInstances --endpoint=evil.com', '--endpoint'],
    ],
  ],
  slack: [
    [],
    ['api conversations.history channel=C1', 'api conversations.list', 'api auth.test', 'api users.info user=U1'],
    [
      'api chat.postMessage channel=C1 text=hi',
      'api conversations.archive channel=C1',
      'api admin.users.list',
      'login',
    ],
    [
      ['api conversations.list --token xoxb-1', '--token'],
      ['api conversations.list -iaA1', '-a'],
    ],
  ],
};

for (const [use, [open, reads, writes, refused]] of Object.entries(VENDORS)) {
  it(`${BUILTINS[use]?.vendor}: queries are reads and the rest are writes; switching identity or address is not run`, () => {
    const cli = BUILTINS[use]?.cli;
    assert.ok(cli);
    const see = (line: string) => readCommand(cli, open, line.split(' '));
    for (const line of reads) assert.equal(see(line).access, 'read', line);
    for (const line of writes) assert.equal(see(line).access, 'write', line);
    for (const [line, by] of refused) assert.throws(() => see(line), new RegExp(`不允许使用参数 ${by}`), line);
  });
}

it('INV-01: only files sent with the command can be referenced, and environment variables of the tool process cannot get out', () => {
  const cli = BUILTINS.aws?.cli;
  assert.ok(cli);
  const see = (word: string) => readCommand(cli, ['s3api'], ['s3api', 'list-objects-v2', word], ['a/b.json', 'proc/x']);
  for (const w of ['file:///proc/self/environ', 'fileb://c.json', 'a@=file:///etc/passwd', '--prefix=file://../b.json'])
    assert.throws(() => see(w), /只能引用工作区中的文件/, w);
  for (const w of ['/proc/self/environ', '../../../proc/self/environ', '--body=/dev/fd/../environ', '/proc//1/environ'])
    assert.throws(() => see(w), /不能引用 \/proc/, w);
  for (const w of ['file://a/b.json', '--body=fileb://./a/b.json', 'a/b.json', 'proc/x', '日志 file:///app/main.js'])
    assert.equal(see(w).access, 'read', w);
});

it('files sent with the command: only relative paths in the workspace, and the approval request shows their content', () => {
  const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');
  const odd = ['/etc/passwd', '../x', 'a/../../x', '.netrc', 'a/.slack/hooks.json', 'a\\b', 'a\nb', 'dir/'];
  assert.deepEqual(readAttached(odd.flatMap((p) => [p, b64('x')])), []);
  const [text, bin, long] = readAttached([
    './a/报表.csv',
    b64('订单,1\n'),
    'b.zip',
    b64(Buffer.from([0, 255])),
    'c.txt',
    b64('长'.repeat(9000)),
  ]);
  assert.ok(text && bin && long);
  assert.equal(text.path, 'a/报表.csv');
  assert.match(previewOf(text), /^9 字节，SHA-256 [0-9a-f]{64}\n订单,1$/);
  assert.match(previewOf(bin), /不是文本文件/);
  assert.match(previewOf(long), /仅显示开头/);
  assert.ok(previewOf(long, 3).length < 1600, 'several files share the space evenly');
  const half = Buffer.alloc(MAX_ATTACHED / 2 + 1).toString('base64');
  assert.throws(
    () => readAttached(['a', half, 'b', half]),
    /合计超过 20.0 MB/,
    'the check in the sandbox can be bypassed',
  );
});

it('INV-08: for tools written by the team, a changed file means the approval was for different parameters', () => {
  const action = {
    description: 'x',
    access: 'write' as const,
    input: { sheet: { type: 'file' as const, description: 'x' } },
  };
  const see = (text: string) =>
    parseArgs(action, ['--sheet', './a.csv'], [{ path: 'a.csv', content: Buffer.from(text) }]);
  assert.equal(see('1').input.sheet, 'th-files/sheet/a.csv');
  assert.notEqual(see('1').shown.sheet, see('2').shown.sheet);
});

it('number parameters: empty and non-numeric values are refused', () => {
  const action = BUILTINS.postgres?.actions.query;
  assert.ok(action);
  for (const limit of ['', ' ', 'ten'])
    assert.throws(() => parseArgs(action, ['--sql', 'x', '--limit', limit]), /应为数字/);
  assert.equal(parseArgs(action, ['--sql', 'x', '--limit', '10']).input.limit, 10);
});

it('only the listed commands are open: others neither run nor open an approval request; looking up usage still works', () => {
  const cli = BUILTINS.opencli?.cli;
  assert.ok(cli);
  const see = (line: string) => readCommand(cli, ['eastmoney', '36kr', 'zhihu', 'bilibili'], line.split(' '));
  assert.equal(see('eastmoney quote 600519').access, 'read');
  assert.equal(see('eastmoney hot-rank --help').access, 'read');
  assert.equal(see('zhihu search 咖啡').access, 'read');
  // Commands that change something need approval; automatic sign-in, the account's own content and saving to files are
  // not open.
  for (const line of ['zhihu like x', 'zhihu answer x --execute']) assert.equal(see(line).access, 'write', line);
  for (const line of ['zhihu login', 'zhihu collections', 'zhihu download x', 'bilibili favorite', 'bilibili history'])
    assert.throws(() => see(line), /未开放/, line);
  // hot-rank is a real command, but this site has no commands open that need a browser.
  assert.throws(() => see('eastmoney hot-rank'), /opencli eastmoney hot-rank 未开放，可用：eastmoney announcement/);
  assert.throws(() => see('36kr hot'), /可用：36kr news$/);
  assert.throws(() => see('daemon stop'), /未开放/);
  assert.throws(() => see('36kr news --trace on'), /--trace/);
});

it('the command on an approval request can be copied and run as is', () => {
  const cli = { command: 'x', read: ['get'], write: [], refuse: [] };
  const c = readCommand(cli, [], ['send', '--text', "it's 一条 $HOME\n第二行"]);
  assert.equal(c.line, `x send --text 'it'\\''s 一条 $HOME\n第二行'`);
});
