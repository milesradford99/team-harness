# Environments

> Which tools, files and networks an agent can use in a task depends on the run mode and on whether the shared environment is set up. This page explains the differences and how to choose.

## How to choose

| Use | Recommendation |
|---|---|
| Long-term use by a team | Sandbox mode, with the [shared environment](environment.en.md) |
| One person or a small team with full trust, whose tasks also need the files, commands and logins of this machine | [Direct mode](direct.en.md) |

Sandbox mode is the default. The service only runs on Linux; on a Mac or on Windows it runs in a Linux virtual machine of its own, see [Install on a Mac](install.en.md#install-on-a-mac) and [Install on Windows](install.en.md#install-on-windows).

If only some tasks need a Mac or Windows, the service can still run on Linux while members [connect their own computers](computers.en.md).

## What agents can use

| | Sandbox with the shared environment | Sandbox without it | Direct mode |
|---|---|---|---|
| System | Its own Ubuntu 24.04 | This machine | This machine |
| Connected repositories, systems and server-side tools | Yes | Yes | Yes |
| Where tools come from | The team's script `env/setup.sh` | This machine; see [Tools on this machine](#tools-on-this-machine) | All tools on this machine; and also the commands installed by `env/setup.sh` |
| Installing system software | Yes, only for the current thread | No | Yes, for the whole machine; if `sudo` needs a password, only for the current thread |
| Files and logins in the home directory | Not visible | Not visible | Can read and write |
| Files on this machine outside the home directory | Not visible | Only system directories such as `/usr` and `/etc`, and the [tools on this machine](#tools-on-this-machine), are visible; cannot write | Depends on the permissions of the user |
| Personal agent settings, skills and MCP servers | Not loaded | Not loaded | Loaded |
| Environment variables of the terminal | Not passed in; set them in the script | Not passed in | Only `PATH`, the proxy and similar settings; others [have to be named](direct.en.md#install) |
| Starting local services | Yes, reachable only inside the task | Yes, reachable only inside the task | Yes |
| `/tmp` | Yes, cleared after each task | Yes, cleared after each task | Yes |
| Model requests through a given VPN or ISP ([network line](line.en.md)) | Supported | Supported | Supported |
| Docker | No | No | If it is installed on this machine |

For direct mode, the row on environment variables is about running as a system service. `team-harness start` uses all variables of the current terminal.

The following is the same in every sandbox:

- **Files**: each thread has its own working directory and home directory. Their content is kept for later messages and cleaned up after 30 days without use. Business repositories are taken out into `projects/` in the working directory when they are needed. `docs/` from the Harness repository is placed in the working directory of each new thread. A sandbox without the shared environment can read system directories such as `/etc`, so do not keep sensitive files there that the login user can read.
- **New projects**: you can ask an agent to create a project from scratch, without preparing a remote repository and without approval. The code is stored on the machine of the service, comes with every new thread and is not cleaned up with the thread. See [Local projects](access.en.md#local-projects) for who can see and change it.
- **Installing dependencies**: project dependencies install into the thread's directory as usual, such as `npm install` or a Python virtual environment.
- **Network**: only HTTP and HTTPS, and every request goes through [access checks](access.en.md). SSH, direct database connections, `ping` and `dig` do not work; use HTTPS addresses for repositories. To query a database or run fixed operations over SSH, add a [server-side tool](tools.en.md). Programs that ignore the proxy environment variables have no network; `fetch` in Node.js needs `NODE_USE_ENV_PROXY=1`.
- **Local communication**: creating Unix sockets is not supported. If a task needs a database, start it over TCP, within the limits of "Starting local services" above.
- **Background processes**: do not rely on them after the task ends; the sandbox ends all of them.
- **Agent versions**: Claude Code is the version that comes with Team Harness, whatever is installed on this machine. Pi and Antigravity are the versions installed on this machine.

### Tools on this machine

The sandbox without the shared environment uses the tools installed on this machine:

- Tools installed with the system package manager work directly.
- Of tools installed in the home directory or elsewhere outside the system directories, such as `/opt`, only Node.js, npm, Go, Python and Rust are supported, including those installed with fnm, nvm, mise, asdf, rustup and uv. Install others with the system package manager.
- Installing the system service records the `PATH` of that terminal. After installing tools in a new directory, run `team-harness service install` again in a new terminal.

## Working directory and isolation

Both modes start in the same place: each thread has its own directory, and the agent starts in `ws/` inside it. Several bots in one thread each have their own. The difference is what it can reach from there. In sandbox mode the system enforces the isolation; in direct mode each thread merely uses its own directory. Think of a locked room for each thread, and of desks in one open room.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/isolation-en-dark.png">
  <img src="../assets/diagrams/isolation-en-light.png" width="960" alt="Isolation in the two modes, with the shared environment available. Sandbox mode: threads A and B are each in a locked room with their own ws/, /tmp and ports, and see nothing outside. The shared environment is the whole system in the room, read-only underneath. Files and logins of this machine do not exist in the room. Direct mode: both threads have a desk in one open room, with their own ws/ but shared /tmp and ports, and can access other threads. The home directory and logins of this machine are shared by all threads, which can read and write them. The shared environment is a toolbox: only its commands are borrowed.">
</picture>

```text
~/.team-harness/          data directory
├── env/<number>/         shared environment, read-only, one for all threads
└── s/<session>/          directory of one thread
    ├── ws/               working directory, where the agent starts
    │   ├── AGENTS.md     team rules
    │   └── projects/     business repositories taken out when needed, separate for each thread
    ├── notes/            notes
    ├── out/              files to send to the thread
    └── sys/              what this thread changed in the shared environment, such as installed software
```

| Outside the working directory | Sandbox mode | Direct mode |
|---|---|---|
| Directories of other threads | Not visible | Can read and write |
| The home directory and the logins in it | Not visible | Can read and write; shared by all threads |
| System directories such as `/usr` and `/etc` | Those of the shared environment; without it, those of this machine, read-only | Those of this machine |
| `/tmp`, ports and processes | Separate for each thread | Shared with this machine |

Before an agent starts in sandbox mode, it gets a set of directories of its own. The root is replaced with the shared environment plus the changes of this thread, and only what is necessary is added, such as the working directory. Other files do not exist in the sandbox, so they can be neither read nor changed.

Direct mode has no such step. The agent is an ordinary program started by the login user, and it can do whatever that user can do. Between threads this means:

- **Separate**: working directories, copies of repositories, conversations, notes, and software installed only for the current thread. A thread runs one task at a time.
- **Possible conflicts**: settings and caches in the home directory, software installed on this machine, `/tmp` and ports. For example, two threads cannot use port 3000 at the same time.
- **Not prevented**: an agent is able to read and change the directories of other threads. Direct mode is therefore only for one person or a small team with full trust.

With a [fixed working directory](direct.en.md#a-fixed-working-directory) in direct mode, all threads start in that directory and no longer have copies of their own.

### The shared environment in direct mode

In direct mode the agent runs on this machine and only borrows commands from the shared environment. Commands installed by the team's script, such as `python3` and `node`, run in the shared environment; others run on this machine. They see different directories:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/commands-en-dark.png">
  <img src="../assets/diagrams/commands-en-light.png" width="960" alt="Where commands run in direct mode. The agent runs on this machine. Its commands, such as cat, git and curl, run on this machine and see its /etc and /usr. Commands from the team's script, such as python3, node and gh, run in the shared environment and see another /etc and /usr. For both, the working directory, the home directory and /tmp are the same files.">
</picture>

| | Commands of this machine | Commands of the shared environment |
|---|---|---|
| Working directory, home directory, `/tmp` | Those of this machine | Those of this machine, with the same content |
| `/usr`, `/etc`, `/var`, `/opt` | Those of this machine | Those of the shared environment |

Reading the same system file with `cat` and with `python3` can therefore give different results. Run `command -v python3` to see where a command comes from: a path that contains `team/bin` means the shared environment. To use the command of this machine, write the full path, such as `/usr/bin/python3`.

The agent is not moved into the shared environment as a whole, because the `sudo` of this machine would not work there, and MCP servers and hooks with absolute paths would break.

## How the service runs

- **Sandbox dependencies**: bubblewrap, socat and ripgrep; uidmap as well for the shared environment.
- **Starts** with the machine, and logging out does not affect it. If the system does not allow it, run `team-harness doctor --fix`.
- **Logs**: `journalctl --user -u team-harness`.

## Notes

- **Ubuntu 23.10 and later** restricts user namespaces for ordinary users by default, so neither the sandbox nor the shared environment can run. The setup wizard and `team-harness doctor` give the command that lifts this. It needs admin rights and applies to the whole machine. Newer versions, such as 26.04, also have an AppArmor rule for bubblewrap, which the command disables too. The shared environment then starts building by itself, without restarting the service.
- **Docker and other containers** usually cannot start the sandbox. Install directly on the operating system or in a virtual machine.
- **Before and after the shared environment**: once it is in use, threads no longer use the tools of this machine, and tools missing from the script are not available. Until the first build is done, or if the system does not support it, threads use the tools of this machine.

## Check the current environment

Run `team-harness doctor`, or look at "Service status" in the admin console, for:

- Whether the sandbox can start, and which system dependencies are missing.
- Whether this machine's Node.js, Go, Python and Rust work in the sandbox.
- When the shared environment was built, or why it failed.

Errors and warnings are summarized under [Runtime problems](install.en.md#runtime-problems) on the "Service status" page; the original is in the log there. You can also show only errors: `journalctl --user -u team-harness -p err`.

For other tools, just ask the bot in a thread, for example "run `gh --version` and tell me the result".

<!-- English version of docs/guides/platforms.md at fddd7dbd84f0 -->
