# Installation guide

> Once installed, Team Harness runs as a service on this machine. Members use it by mentioning the bot in a Feishu group or by sending it a private message.

## Requirements

| Item | Requirement |
|---|---|
| Operating system | Linux; macOS 14 or later, see [Install on a Mac](#install-on-a-mac); or Windows 10 22H2 or Windows 11, see [Install on Windows](#install-on-windows) |
| Network | Can reach the model service, Feishu and the code platform. No public IP address is needed |
| Account | A dedicated ordinary user; root is not supported. Installing system dependencies needs admin rights once. Without sudo, an admin can install them for you |
| Node.js | 22.21 or later in version 22, 24.14 or later in version 24, or 26 and later. If it is missing or does not match, the install script downloads a copy used only by Team Harness |
| System dependencies | Installed by the script. To prepare them in advance: `sudo apt-get install -y git bubblewrap socat ripgrep uidmap` |
| Development tools | What agents need to run tests, such as Go or Python. See [Tools on this machine](platforms.en.md#tools-on-this-machine) for what the sandbox can use. A team can also configure one [shared environment](environment.en.md) |

All you need is an API key for one model and a Feishu account. Neither has to be prepared in advance: the setup wizard explains how to get them. Without an API key you can [try it with a small local model](#try-it-with-a-small-local-model) first.

## Install

```bash
git clone https://github.com/milesradford99/team-harness
cd team-harness
./install.sh
```

The script builds and installs the `team-harness` command, adds missing system dependencies and opens the setup wizard in the browser. When admin rights are needed, `sudo` asks for the password once in the terminal. If the global npm directory is not writable, it installs to `~/.local` and adds that to `PATH`. Run `./install.sh --help` for all options.

The project is not on npm yet. On Linux it is installed from source; for Mac and Windows there are also installers.

### Use an installer

When a [release](https://github.com/milesradford99/team-harness/releases) comes with installers, you can download one for a Mac or Windows. It needs neither Git nor any commands.

| Computer | The file name ends in |
|---|---|
| Mac with an Apple chip | `mac-apple.pkg` |
| Mac with an Intel processor | `mac-intel.pkg` |
| Windows | `windows.exe` |

The installers are not signed, so the system stops them at first. Only download them from the page above. If you have the [GitHub CLI](https://cli.github.com/) and are signed in, you can verify that an installer was built by the repository of this project:

```bash
gh attestation verify <installer> --repo milesradford99/team-harness
```

When you open the installer:

- **Mac**: double-click the installer and click "Done" in the message. Open "System Settings > Privacy & Security", click "Open Anyway" at the bottom and follow the steps, which ask for your password.
- **Windows**: click "More info" in the message, then "Run anyway". Windows 11 with Smart App Control on may not run it at all; [install from source](#install-on-windows) instead.

A terminal window then opens and shows the progress, and the setup wizard opens in the browser at the end. If Windows has to restart, press Enter; the installation goes on when you have signed in again. If it is interrupted, open the installer again to go on.

After that, open the admin console with "Team Harness" in the Applications folder or the start menu. Requirements and updates are the same as for an installation from source, described below; to uninstall, see [Stop and uninstall](#stop-and-uninstall).

### Install on a Mac

The commands are the same. The script creates a Linux virtual machine of its own, installs Team Harness in it and opens the setup wizard in the browser of the Mac. After that, the commands and the admin console are the same as on Linux.

| Item | Details |
|---|---|
| Requirements | macOS 14 or later and 15 GB of free disk space. No other program may use the ports 17786 and 17788 |
| Download | About 700 MB. If it is interrupted, run `./install.sh` again to go on. Once the wizard is done and the service has started, it downloads about 600 MB more in the background for the [shared environment](environment.en.md) |
| Memory | The virtual machine uses at most a third of the computer's memory, no less than 2 GB and no more than 6 GB |
| Permissions | Your password is asked for once, to start with the computer. Without it everything is installed too, but you have to run `team-harness vm start` after the computer restarts |

- **Starting**: it starts before anyone logs in. With FileVault on, the disk has to be unlocked at the computer first.
- **Sleep**: the bot does not answer while the computer sleeps. Turn off automatic sleep in the system settings.
- **Clock**: the virtual machine uses the time of this computer; when the computer's clock is wrong, so is the one in the virtual machine. Turn on automatic time setting in the system settings.
- **Proxy**: it uses the system proxy of this computer, or connects directly if none is set. Turning the proxy or a VPN on or off, or changing it, needs no restart: connections in use are ended and made again, and the bot is usually back within 20 seconds. A model or Feishu that can only be reached through the proxy does not work while it is off.
- **Memory**: after heavy tasks, the virtual machine does not give memory back by itself. When it takes more than 3 GB and there have been no tasks and no commands in use for 30 minutes, it restarts once, and the bot does not answer for about 10 seconds. This happens at most every 6 hours.
- **Files**: the virtual machine cannot reach the files and logins of the Mac, and neither can [direct mode](direct.en.md). To run tasks on this Mac, an admin can [connect it](computers.en.md).
- **Private repositories**: if you install from a private repository, the virtual machine does not have the git login of this Mac, so "Update" in the admin console does not work. Run `git pull`, `./install.sh --no-start` and `team-harness service install` in the source directory instead.

```bash
team-harness vm              # whether the virtual machine runs, its memory, and the ports open to the internal network
team-harness vm stop         # shut it down; the bot does not answer until it is started again
team-harness vm start        # start it
team-harness vm uninstall    # back up to the home directory, then delete the virtual machine and all data after asking
```

### Install on Windows

As on a Mac, Team Harness is installed in a Linux virtual machine of its own. Install [Git](https://git-scm.com/download/win) first. Then open an ordinary PowerShell window, not one with admin rights:

```powershell
git clone https://github.com/milesradford99/team-harness
cd team-harness
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

The first run asks for admin rights once and then tells you to restart Windows. After that, go back to the source directory and run the last command again: the installation goes on and opens the setup wizard. Choose "Restart", not "Shut down".

| Item | Details |
|---|---|
| Requirements | Windows 10 22H2 or Windows 11, an Intel or AMD processor, virtualization turned on in the BIOS, and 15 GB of free disk space. No other program may use the ports 17786 and 17788 |
| Download | About 700 MB, and 190 MB more if QEMU is not on the computer. If it is interrupted, run the command again to go on. Once the wizard is done and the service has started, it downloads about 600 MB more in the background for the [shared environment](environment.en.md) |
| Permissions | Admin rights once, to install QEMU, turn on "Windows Hypervisor Platform", start with the computer, and let devices of the internal network reach the entry for [connecting computers](computers.en.md), the task page and background web services |

- It starts with the computer before anyone logs in, and goes on after you log out.
- With "Windows Hypervisor Platform" on, old versions of VMware and VirtualBox may be slower or not work.
- What is said [for the Mac](#install-on-a-mac) about the proxy, memory, sleep, the clock and files is the same here, and so are the commands that start with `team-harness vm`.
- If you install from a private repository, "Update" in the admin console does not work. Run `git pull` in the source directory, then `install.ps1` again with `-NoStart`, and then `team-harness service install`.
- `team-harness vm uninstall` does not remove QEMU or turn off "Windows Hypervisor Platform", because other programs may use them. You can do that in the settings of Windows.

## Language

Team Harness speaks English and Chinese. A new installation follows the language of the system. To change it, use the button at the top right of the setup wizard, or "Language" under "General settings". The service restarts once by itself; if it runs in a terminal, restart it there. The language applies to the whole team: the admin console, messages and cards, the task page and the command line. The built-in prompts are in English whatever this setting says. The agent answers in the language of the person asking; if it should always use one language, say so in the team rules.

An installation made before this setting existed stays in Chinese after an upgrade. You can change it at any time.

## Time zone

By default the service uses the time zone of the machine it runs on. If the server is in another time zone than the team, change "Time zone" under "General settings" in the admin console. It takes effect at once, without a restart, and does not affect other programs on the machine. You can also write the IANA name of a time zone into `~/.team-harness/config.json`, such as `"timezone": "Asia/Shanghai"`.

The time zone applies to the whole team: messages and cards, the admin console, the task page, the command line, newly arranged scheduled tasks and the time agents see. A few things stay as they are:

- Existing scheduled tasks keep running at the same moments.
- Tasks in progress and background tasks keep the time zone they started with.
- Commands on a member's computer use the time zone of that computer.

## Setup wizard

| Step | What you do |
|---|---|
| Runtime environment | System dependencies and the sandbox are checked automatically. If all is well it moves on; otherwise you can [repair with one click](#automatic-repair). If the shared environment cannot be used, repair it or choose "Use the tools of this machine for now" |
| Model | Choose a provider, enter the API key and verify it. This also checks whether the model accepts images |
| Feishu | Click "Create the app in Feishu" and confirm in Feishu. Permissions, events and callbacks are configured automatically, and the account that confirms becomes the first admin. If your organization restricts creating apps, set it up by hand; see [Connect Feishu](feishu.en.md) |
| Start | Open the group that was created and send the first message. Installation is complete once the answer arrives |

<img src="../assets/en/setup-ask.png" alt="Last step of the setup wizard: the group was created; open it and send the first message">

After you confirm in Feishu, the following happens automatically. If something fails, the page gives the reason and you can try again:

- A Harness repository is created on this machine for team rules, skills and notes. It is not uploaded.
- The system service is installed and started, and starts with the machine. If you do not want this, choose "Do not install the service, only run it in a terminal" in the Feishu step.
- The group "Team Harness" is created and enabled, and the account that confirmed joins it.

The service then downloads about 600 MB in the background to build the [shared environment](environment.en.md). You can use Team Harness meanwhile.

Progress is saved. Run `team-harness` again to continue.

After the first answer, the admin console opens the **Tutorial**, which goes through the main uses in the recommended order: submitting a task, adding to it in its thread, remembering a team convention, connecting a code repository, opening a PR, arranging a scheduled task and inviting colleagues. Each step is done in Feishu, and the page moves on by itself. You can skip a step or close the tutorial at any time; the entry disappears when it is finished. To do it again, click "Start over" under "General settings".

<img src="../assets/en/tour.png" alt="Tutorial: the current step and a message to copy on the left, all steps on the right">

**Model plans**: an API key billed by usage is recommended. Before using a subscription plan, make sure the provider's terms allow several people to share it and programs to call it. For example, the terms of the Ark Agent Plan only say that it may be used in AI tools.

**Connecting code repositories**: after installation, set up the code platform under "Overview" in the admin console. GitHub can create an app with one click, GitLab and Gitee use access tokens; then choose the repositories to connect. Until then, agents cannot see the team's repositories. The Harness repository can be moved to a code platform at any time under "General settings", with its rules, skills, notes and history.

**Remote installation**: if the machine has no browser, the terminal shows two steps: run an `ssh -L …` command on your own computer, then open the address shown. The port is different each time; run `team-harness web --port 7788` to fix it.

**Branch protection**: when the Harness repository is on a code platform, Team Harness can push branches to it. Protect its main branch, so that team rules are not changed without review. The wizard checks this and explains how to set it.

### Try it with a small local model

Without an API key, click "No API key? Try it with a small local model first" below the form in the model step. Qwen3.5-4B then runs on this machine, and conversations are not sent to a model provider.

| Item | Details |
|---|---|
| Requirements | 16 GB of memory, 4 GB of free disk space |
| Download | About 2.8 GB in total. The model comes from Hugging Face or ModelScope: the faster one is chosen automatically, or you can choose, for example to save proxy traffic. The program that runs it is about 33 MB and comes from GitHub. Downloads connect directly first and fall back to the system's proxy settings. They resume after an interruption |
| Speed | About half a minute per answer with a graphics card, over a minute without. One task runs at a time; others queue |
| Good for | Questions, reading and writing files, and simple commands. It gets harder tasks wrong, so check the answers |

For real use, click "Change the model" under "Overview" and enter an API key. The local model stops, and its files can be deleted under "Overview". It cannot be used while a [network line](line.en.md) is enabled.

## Admin console

After installation, run `team-harness` to open the admin console:

- **Overview**: whether the bots work, what needs attention, and activity in the last 7 days. You can sign in again, replace expired credentials and enable groups right here.
- **Activity**: task records, approvals and usage, including the model each task used, the systems it accessed and where the permission came from.
- **Members and access**: who can use the bots and which repositories they can change. Changes take effect immediately, are recorded under access changes, and all admins are notified. If a member cannot use the bot, click "Someone cannot use it? Find out why", choose the member, and go through the checks.
- **Bots and tools**: the model, run mode and Feishu app of each bot, the model accounts and network line they use, and the external tools and credentials they can access.
- **Internal network**: [members' computers](computers.en.md) and the [task page](tasks.en.md).
- **System**: starting, restarting, [stopping and uninstalling](#stop-and-uninstall) the service, configuration checks and logs, updates, the Harness repository and more.

If you do not know where a setting is, use the search at the top left.

<img src="../assets/en/why.png" alt="Find out why: choose a member and a group, and every check is listed; the one that failed can be fixed by enabling the group right there">

To change a model, click it under "Bots" and choose from the provider's list or enter a name. It is saved only after it is verified, and takes effect immediately.

**Changing settings**: changes take effect when saved, without restarting the service. Running tasks finish with the old settings. If a change cannot take effect, the service keeps the old settings and every page gives the reason at the top; fix it and click "Retry". Only updating, changing the [environment variables of the service](#environment-variables-of-the-service), switching the message channel and changing the language need a restart.

The address of the admin console contains an access token. Anyone who has it can change permissions, so do not share it. The address stops working when you press Ctrl-C; a service that is already running is not affected.

Everything can also be done on the command line; see `team-harness --help`. To try it only in a terminal, skip the Feishu step of the wizard and run `team-harness start`.

### Runtime problems

What goes wrong while the service runs is collected under "Runtime problems" on the "Service status" page: errors and warnings in the service log, failed tasks, and tool calls that did not work. Identical problems are merged into one line with the count and the last time, and are kept for 7 days. Those of the last 24 hours are also shown under "Overview".

<img src="../assets/en/problems.png" alt="Runtime problems on the Service status page: the bot that analyzes them every day, then each problem with its count and task, and the bug report that can be submitted or copied">

A bot can analyze and fix them:

1. Click "Choose", and select an admin and a bot.
2. This admin gets a card in their private chat in Feishu. Once they click "Agree", the first analysis starts.
3. After that, the service checks every day at 9:00 and only starts an analysis if there are new problems or known ones became much more frequent. You can also click "Analyze now" at any time.

The analysis runs in this admin's private chat, with their access and the quota of the bot's model. Changes that need approval still need it. What cannot be handled automatically is listed: who has to do what, where, and how to check that it is solved. Names, repositories, addresses and credentials are removed before anything is handed to the bot; from groups that can read sensitive repositories it only gets the kind of problem and the count.

If the cause is a bug of Team Harness, the bot prepares a report. It is never sent automatically. Check the text under "Service status", then click "Submit an issue" to open the filled-in GitHub page. Without a GitHub account, click "Copy" and pass it on to the developers.

## Automatic repair

Opening the setup wizard or the admin console checks the environment of this machine, such as system dependencies, the sandbox and restrictions on user namespaces.

| Situation | What happens |
|---|---|
| No password is needed | Repaired automatically |
| Admin rights are needed | Click "Repair with one click". On a desktop, the system asks for the password in a window; otherwise enter it in the terminal where `team-harness` runs. The web page never sees the password |
| This account has no admin rights | The page shows a command for an admin to run |
| A person has to decide, for example an expired credential or a missing Feishu permission | Handle it to the right of the item under "Service status", for example "Authorize again" or "Replace"; for others click "Handle it" to open the item with the problem |

You can see the commands before you click. `team-harness doctor --fix` in a terminal does the same.

Automatic repair changes system settings. On Ubuntu, the sandbox needs the restriction on user namespaces lifted, which is written to `/etc/sysctl.d/60-team-harness.conf`; on 26.04 `/etc/apparmor.d/bwrap-userns-restrict` is also disabled. Both apply to the whole machine.

## Update and roll back

"Updates" in the admin console shows what a new version contains. Click "Update" to download it, install it and restart the service. The command line works too.

<img src="../assets/en/version.png" alt="Updates: the current version, what the latest version contains, the installed versions and the button to roll back">

```bash
team-harness update                       # update to the latest version
team-harness rollback                     # roll back to the version installed before
team-harness rollback 0.1.0-1e59b2e       # roll back to a given version
```

- **Running tasks** are interrupted by the restart and continue once the service is up, even after several restarts in a row.
- **Source**: the default branch of the remote (`origin`) of the source directory you installed from, using this machine's git login. The source directory can be deleted after installation.
- **A service running in a terminal** is not restarted after an update. Press Ctrl-C there and run the same command again. Until then, the admin console says that the service still runs the old version.
- **If it does not start**: the old version is restored automatically, with the reason and the log.
- **Rolling back** only replaces the program. Task records, permissions and configuration are kept, and no network is needed. The current version and the 2 versions installed most recently are kept.
- **Harness repository**: in a repository created by the setup wizard, the new version's instructions, default setup script and similar files are merged after an update. The team's changes are kept, and team rules you have edited do not change. If direct pushes to the main branch are not allowed, the update is pushed to a separate branch and the admins are asked to merge it.
- **Backups**: before each update or trial, the database and `config.json` are backed up to `~/.team-harness/backups`; the last 3 are kept. Use them only if data is damaged: [stop the service](#stop-and-uninstall), delete `brain.db-wal` and `brain.db-shm`, copy the backup over `brain.db` and start the service. Permissions revoked after the backup come back, so check them again. These backups do not include local projects and are on the same disk as the data, so they do not replace a [full backup](#back-up-and-restore).

### Try out a branch or PR

Changes that need checking in a real environment before they are merged can be installed from "Try out a branch or PR" under "Updates". The list shows branches of the source repository that are not merged into the default branch. PRs from forks are not included.

<img src="../assets/en/version-trial.png" alt="Updates: the branches and PRs that can be tried out, below the current version and the installed ones">

1. Find the PR or branch, click "Try out" and confirm. It is installed and the service restarts. If it does not start, the old version is restored.
2. When you are done, click "End the trial" under "Updates" to return to the version from before. That version is kept during the trial. If the branch you are trying does not have this button, roll back under "Installed versions" or run `team-harness rollback <version>`.

- **Security**: the code of the branch is not merged yet and can use all credentials while it runs. Only try out changes you trust.
- **Data**: task records, permissions and configuration from the trial are kept, and changes to the Harness repository are not undone.
- **Settings**: if you chose a new setting during the trial, such as a new agent, change it back before you end the trial. Otherwise the old version cannot start and the trial version is restored. If the admin console does not open either, stop the service, copy the backup `.config.json` named after the version from before the trial over `~/.team-harness/config.json`, and run `team-harness rollback <version>`.
- **New commits on the branch**: open "Updates" again and try it out once more.

Versions installed before this feature existed need one run of `git pull`, `./install.sh --no-start` and `team-harness service install` in the source directory.

After upgrading Node.js, run `team-harness service install` again.

### Environment variables of the service

Installing or restarting the service keeps the proxy settings, `PATH` and similar variables of the current terminal. Those not set in this terminal keep the values the service had, and the page lists which ones.

- To change one: run `team-harness service install` in a terminal where the new value is set.
- To remove one: set it to empty, for example `HTTPS_PROXY= team-harness service install`.
- To clear all: run `team-harness service remove`, then install again.

### Only one service

Only one service can run on a data directory, so that Feishu messages are not split between two at random. If it already runs in a terminal, the admin console does not start another; go back to that terminal, press Ctrl-C and run it again.

The first start prepares the environment, which can take a few minutes. Until then it shows "Starting".

If you are told that the service stops when you log out of the system, run `team-harness doctor --fix`.

## Credentials

Replace a credential on the page of the bot, system or tool that uses it. All of them are listed under "Credentials", and those about to expire appear under "Overview". On the command line:

```bash
team-harness key                                                   # list credentials, their use and when they expire
team-harness key set github --owner "Alex Chen" --expires 2027-03-01   # add or replace; the input is hidden
```

A new value takes effect immediately. When you connect or replace a GitHub or GitLab token in the admin console, the expiry date is read from the platform, or you can enter it. For other credentials and on the command line you enter it yourself. For credentials with an expiry date, the bot sends the admins a private message 14 days before, 3 days before and on the day.

If the model service does not respond for a while, the task is retried automatically up to 4 times, after 1, 3, 10 and 30 minutes. If authentication fails it is retried once; if that fails too, the admins get a private message that the API key or sign-in no longer works. Replace it and click "Retry" on the failed task.

Credentials are stored in `~/.team-harness/secrets.json`, unencrypted and readable only by the current user ([why, in Chinese](../decisions/security.md)). For systems connected by signing in, tokens are in `~/.team-harness/logins/` with the same permissions; on another machine you have to sign in again. Do not share this user with others, and keep backups of the directory safe.

## Back up and restore

```bash
team-harness backup /mnt/backup           # back up to one file; the service can be running
team-harness restore <file>               # restore into an empty data directory, on a new machine or after a disk failure
```

- **Included**: task records, permissions, scheduled tasks, configuration, and the projects and Harness repository stored on this machine.
- **Not included**: credentials and logins, the conversations of agents, the working directories of threads (including code that was not pushed), and the pairings of members' computers.
- **Keeping it**: the file is not encrypted and contains the text of tasks and answers. Store it on another disk or machine. Backups are not made automatically.
- **Restoring**: [install](#install) on the new machine without opening the wizard (`./install.sh --no-start`), run `restore`, then follow the steps it lists to enter credentials and start. The version must not be older than the one that made the backup.
- **Afterwards**: permissions revoked after the backup are valid again, so check them before you start. Tasks unfinished at the time of the backup do not continue. Old threads can still be used; the agent reads the thread again.

## Stop and uninstall

Open "Service status" in the admin console.

| Action | Effect |
|---|---|
| Stop the service | The bots no longer respond and the service no longer starts with the machine. Data and configuration are kept. Click "Start the service" on the same page when you need it again |
| Uninstall | Stops the service and deletes the program. The data directory `~/.team-harness` is kept, and a new [installation](#install) continues with it |
| Uninstall and delete data | Stops the service, saves a [backup](#back-up-and-restore) to your home directory, then deletes the program and the data directory. You have to type `team-harness` to confirm. This cannot be undone. If the backup fails, nothing is deleted |

- Running tasks are interrupted. Before you delete the data, make sure that the code in threads is pushed; the backup does not include code that was not pushed.
- On a Mac or Windows, "Stop the service" only stops the service in the virtual machine. To stop the whole virtual machine, use `team-harness vm stop`. To uninstall, run `team-harness vm uninstall` in a terminal on that computer; it makes a backup and then deletes the virtual machine with all its data.
- If the service runs directly in a terminal, press Ctrl-C there first, then uninstall.
- If the admin console does not open, `team-harness service remove` stops the service and `team-harness service install` starts it again.

The following is not deleted. Remove it yourself if you no longer need it:

- The Feishu app, the GitHub App and access tokens: delete them on their platforms.
- The connecting program on members' computers, see [Connect members' computers](computers.en.md).
- The source directory, and the system packages, system settings and agent programs, such as Claude Code, that were added during the installation.
- The `PATH` line that the install script added to `~/.bashrc` or `~/.zshrc`, marked `# Team Harness`.

## Take over a session

To continue the task of a thread in a terminal, run `team-harness takeover` to list recent threads, then `team-harness takeover <session>`. Follow the instructions to continue in another terminal with your own Claude Code, and press Enter to hand it back when you are done.

While you have it, the bot does not handle new messages in that thread. Afterwards it continues from where you left off.

## Use another agent

- **Pi**: run `team-harness --agent pi`. It is installed automatically if missing. The sandbox, permissions, approvals and notes stay the same; existing threads start a new session.
- **Google Antigravity**: direct mode only. Run `team-harness --direct --agent antigravity`; see [Use Google Antigravity](direct.en.md#use-google-antigravity).
- **Direct mode**: uses the agent on this machine and its sign-in, without a sandbox or approvals; see [Direct mode](direct.en.md).

<!-- English version of docs/guides/install.md at 3816a1df047d -->
