// The help of the command line: an overview, and detailed usage for each command.
import { tr } from '../lang/index.ts';

const OVERVIEW = tr`Team Harness: an AI agent service shared by a team

Usage:
  team-harness [command] [options]

Without a command it opens the web page: the setup wizard on first use, the admin console after that.

Common commands:
  start                start the service (in the foreground)
  service              show, install or remove the system service
  doctor               check the runtime environment and the configuration
  usage                show the usage
  takeover             take over the session of a thread in the terminal
  claude               run the separately signed-in Claude Code of direct mode
  update, rollback     update, or roll back to an installed version
  backup, restore      back up the data, or restore it from a backup

Configuration and access:
  key                  manage credentials
  connect              manage connected systems
  tool                 manage server-side tools
  open                 enable a group
  grant, revoke, why   grant, revoke and look up access
  admin                manage admins

Options:
  --data-dir <dir>     data directory, ~/.team-harness by default
  -h, --help           show this help
  -v, --version        show the version

Run team-harness <command> --help for detailed usage.`;

const TARGETS = tr`Who:
  feishu:on_xxx        a member
  feishu:oc_xxx        a group, read only
  role:<name>          a role

Resources:
  gitlab/shop/order    a single repository
  gitlab/shop/*        a whole group of repositories
  business             all business repositories

The numbers of members and groups are shown in the admin console.`;

const GRANT = tr`Access:
  read                 read, usually to let a group read a sensitive repository
  write                write; valid for 90 days by default when granted to a member
  own                  owner; can write and approve requests of others
  member               join a role; write the resource as role:<name>`;

const DETAILS: Record<string, string> = {
  web: tr`Open the setup wizard or the admin console

Usage:
  team-harness [options]

Options:
  --port <port>        use a fixed port, for port forwarding when logged in remotely
  --agent <name>       agent: claude-code, pi or antigravity, claude-code by default;
                       antigravity only works in direct mode and needs --direct
  --direct             direct mode: runs the agent directly on this machine without a sandbox,
                       gateway or approvals, for authorized members only; see docs/guides/direct.en.md
  --dir <dir>          working directory in direct mode, shared by all threads`,
  start: tr`Start the service in the foreground

Usage:
  team-harness start [--data-dir <dir>]

Press Ctrl-C to stop it. To start it with the machine, use team-harness service install.`,
  service: tr`Show, install or remove the system service

Usage:
  team-harness service             show its status
  team-harness service install     install and start it; it then starts with the machine
  team-harness service remove      stop and remove it

Run service install again after upgrading Node.js.`,
  update: tr`Update to the latest version on the default branch of the source repository and restart the service

Usage:
  team-harness update

If the new version does not start, the previous one is restored automatically. The database and the configuration are backed up first.`,
  rollback: tr`Roll back to an installed version and restart the service

Usage:
  team-harness rollback            to the version installed before; when trying out a branch, to the version before that
  team-harness rollback <version>  to the given version, such as 0.1.0-1e59b2e

Only the program changes; task records, access and configuration are kept. No network is needed. Installed versions are listed under "Updates" in the admin console.`,
  backup: tr`Back up task records, access, scheduled tasks, configuration and the projects kept on this machine to one file. It also works while the service is running

Usage:
  team-harness backup <dir>        such as team-harness backup /mnt/backup

Not included: credentials and account logins, the agents' conversations, and the working directories of threads (including code that was not pushed).
The file is not encrypted and contains the text and answers of tasks. Keep it safe.`,
  restore: tr`Restore a backup into an empty data directory; existing data is never overwritten

Usage:
  team-harness restore <file> [--data-dir <dir>]

Credentials have to be entered again afterwards; the steps are listed when it is done. Access withdrawn after the backup is valid again, and tasks unfinished at the time of the backup do not continue automatically.`,
  doctor: tr`Check the runtime environment and the configuration, and say how to fix problems

Usage:
  team-harness doctor [options]

Options:
  --fix                repair the runtime environment automatically, such as installing missing
                       dependencies. If administrator rights are needed, sudo asks for the password

The check sends one minimal request to the model service. The exit code is 1 if something failed.`,
  usage: tr`Show the usage and compare it with the count of the agent's SDK

Usage:
  team-harness usage [--prices <file>]

Options:
  --prices <file>      price list of the models, in JSON`,
  takeover: tr`Take over the session of a thread in the terminal

Usage:
  team-harness takeover            list recent threads
  team-harness takeover <session>  take over the session and hand it back when done

Meanwhile the bot does not handle new messages in this thread.`,
  claude: tr`Run the separately signed-in Claude Code of direct mode; it does not affect the Claude Code on this machine

Usage:
  team-harness claude                      open the interactive interface
  team-harness claude auth login           sign in, or switch to another account
  team-harness claude auth status --text   show the current account
  team-harness claude auth logout          sign out
  team-harness claude mcp add <...>        add an MCP server; with --scope user it applies to all threads

Arguments after claude are passed to Claude Code unchanged. Put the account or the data directory before claude if needed:
  team-harness --account <name> claude auth login
  team-harness --data-dir <dir> claude auth login`,
  key: tr`Manage credentials. Their content is never shown and cannot be given on the command line

Usage:
  team-harness key                 list credentials, what they are used for and when they expire
  team-harness key set <name>      add or replace one, read from the keyboard or a pipe
  team-harness key remove <name>   delete one

Options:
  --owner <name>       owner
  --expires <date>     expiry date, such as 2027-03-01; reminders start 14 days before`,
  connect: tr`Manage connected systems

Usage:
  team-harness connect                                  list connected systems
  team-harness connect <platform> --repos <repo,repo>   connect github, gitlab or gitee
  team-harness connect <configuration file>             connect another system
  team-harness connect --off <name>                     disable; configuration and access are kept
  team-harness connect --on <name>                      enable again
  team-harness connect --remove <name>                  remove
  team-harness connect --export <name>                  print the current configuration

Options:
  --repos <repos>      business repositories, separated by commas; a whole group is written as 'shop/*'
  --sensitive <repos>  sensitive repositories, readable only by the groups named
  --host <domain>      domain of a self-hosted server; on an internal network, git.corp,10.0.0.5:443
  --key <name>         credential to use, by default the one with the platform's name
  --read-key <name>    credential for reading, by default the same as --key
  --app-id <number>    number of the GitHub App; its private key is the credential github-app by default
  --git-user <login>   login name on Gitee
  --superuser          the credential is a super account; connecting needs an extra confirmation
  --yes                skip the confirmation
  --print              only print the configuration, do not connect

For the format of the configuration file see docs/guides/access.en.md.`,
  tool: tr`Manage server-side tools

Usage:
  team-harness tool                                     list enabled tools
  team-harness tool enable <dir> --for <scope>          enable or update; the directory needs a tool.json
  team-harness tool show <name>                         show the declaration; for an MCP server, all its tools
  team-harness tool for <name> --for <scope>            change who can use it
  team-harness tool off <name>                          disable; configuration and access are kept
  team-harness tool on <name>                           enable again
  team-harness tool remove <name>                       remove

Scope:
  all                  all enabled groups and private chats
  named                only the groups named
  sensitive            only the groups named, and these groups have limited access to websites
  <group,group>        these groups, such as feishu:oc_xxx

Options:
  --name <name>        name of the tool, by default the name of the directory
  --yes                skip the confirmation

Tools in tools/ of the Harness repository ask for confirmation by themselves and do not need this command.
How to write one: docs/guides/tools.en.md.`,
  open: tr`Enable a group. Its members can then submit tasks and read all business repositories

Usage:
  team-harness open <group>

Example:
  team-harness open feishu:oc_xxx`,
  grant: tr`Grant access

Usage:
  team-harness grant <who> <access> <resource> [--days <days>]

${GRANT}

${TARGETS}`,
  revoke: tr`Revoke access

Usage:
  team-harness revoke <who> <access> <resource>

${GRANT}

${TARGETS}`,
  why: tr`Look up who can write to a resource, and why

Usage:
  team-harness why <resource>`,
  admin: tr`Manage admins

Usage:
  team-harness admin                   list admins
  team-harness admin add <member>      add one, such as feishu:on_xxx
  team-harness admin remove <member>   remove one`,
};

/** Detailed usage of a command; the overview if none is given or it does not exist. */
export function helpFor(command = ''): string {
  const name = command === 'init' ? 'web' : command;
  return (Object.hasOwn(DETAILS, name) ? DETAILS[name] : undefined) ?? OVERVIEW;
}
