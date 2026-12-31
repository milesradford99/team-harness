// Slack: all APIs are POST, and only the method name shows whether it reads or writes, so the official command line
// runs on the service's side (D-79).

import { tr } from '../../lang/index.ts';
import { builtin, packed } from './builtin.ts';

export const slack = builtin({
  category: 'chat',
  vendor: 'Slack',
  about: tr`Reads channel messages, threads and members with the official command line slack; sending messages needs approval.`,
  start: { name: 'slack', description: tr`Slack: channel messages and threads` },
  site: 'https://api.slack.com/apps',
  prepare: [
    tr`Create a separate app in the workspace.`,
    tr`Under OAuth & Permissions, add these Bot Token Scopes: \`channels:read\`, \`channels:history\`, \`users:read\`. To send messages, also add \`chat:write\`.`,
    tr`Install it to the workspace, copy the Bot User OAuth Token and enter it below.`,
    tr`Invite the app to the channels it should read.`,
  ],
  caution: tr`The channels the app can read are open to all enabled groups, and groups cannot be told apart by channel.`,
  env: { SLACK_SKIP_UPDATE: 'true', SLACK_DISABLE_TELEMETRY: 'true' },
  fields: [{ where: 'keys', name: 'SLACK_BOT_TOKEN', label: 'Bot User OAuth Token' }],
  connect: { SLACK: 'slack.com:443' },
  check: ['api', 'auth.test'],
  cli: {
    command: 'slack',
    download: packed(
      (p) => `https://downloads.slack-edge.com/slack-cli/slack_cli_4.17.0_${p}.tar.gz`,
      [
        ['linux-x64', 'linux_amd64', '989e059911e5862a1c6587066788bea6bf4f745e5899356f49f25158bb43f078'],
        ['linux-arm64', 'linux_arm64', '65ebbae420d8fe1ab8dbfb77204a9742453c052f7b110353174b6d0927869505'],
      ],
      'bin',
    ),
    read: (
      '*.list *.info *.history *.replies *.members *.get auth.test ' +
      'search.* assistant.search.context users.lookupByEmail users.conversations'
    )
      .split(' ')
      .map((m) => `api ${m}`),
    write: ['api admin.*', 'api apps.*'],
    // Changing identity or headers; --verbose prints the content of requests.
    refuse: [
      '--token',
      '--app',
      '-a',
      '--team',
      '-w',
      '--config-dir',
      '--no-auth',
      '--header',
      '-H',
      '--verbose',
      '-v',
    ],
  },
});
