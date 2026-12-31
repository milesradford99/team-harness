// Launcher of the official AWS command line: turns off paging and instance metadata, makes help give only the
// documentation address, then runs the command unchanged.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tr } from '../../lang/index.ts';
import { become, find, rootsWith } from './exec.ts';

// The default help needs groff, which most machines lack. This switch can only be set in the config file.
const config = join(process.env.HOME ?? '', 'aws-config');
writeFileSync(config, '[default]\ncli_help_output = url\n');

const roots = rootsWith(join(dirname(find('aws') ?? ''), 'awscli/botocore/cacert.pem'));
const missing = tr`aws is not installed on the machine running the service; install the AWS CLI following the official documentation`;
become(
  'aws',
  process.argv.slice(2),
  {
    AWS_CONFIG_FILE: config,
    AWS_PAGER: '',
    AWS_EC2_METADATA_DISABLED: 'true',
    ...(roots ? { AWS_CA_BUNDLE: roots } : {}),
  },
  missing,
);
