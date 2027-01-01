# Direct mode

> Runs Claude Code, Pi or Google Antigravity directly on this machine. Everything in sandbox mode is available, plus the files, commands, logins and network of this machine, without approvals or restrictions. Claude Code and Antigravity can sign in to a separate account or use the sign-in and settings already on this machine.
> It suits one person or a small team with full trust. For more people, use the default sandbox mode, or [run both kinds of bots side by side](#use-it-alongside-bots-in-sandbox-mode).

## Risks

- **An authorized member can do as much as someone who can log in to this machine.** Direct mode has no sandbox and no approvals. Authorized members can have the agent do anything this user is allowed to do, including reading credentials and changing the data of Team Harness.
- **Isolation between threads is not enforced.** Each thread uses its own working directory, but an agent is able to read and change those of other threads. See [Working directory and isolation](platforms.en.md#working-directory-and-isolation).
- Only authorize members you trust completely. The bot does not respond in external groups.

## Use it alongside bots in sandbox mode

The run mode is set for each bot: [add a bot](feishu.en.md#add-more-bots) under "Bots" in the admin console and switch one of them to direct mode. For example, the whole team uses a bot in the sandbox, and a few authorized members also use one in direct mode.

- **Access**: each kind follows its own rules. Bots in the sandbox still need groups to be enabled and approvals. Bots in direct mode can only be used by admins and authorized members.
- **Credentials**: an agent in direct mode runs as the same user as the service. It can read the API keys of sandboxed bots, all credentials and the task records of every group, and can change access. Only authorize members who may see all of this.
- **Accounts**: they can share one signed-in account or have their own; see [Model accounts](accounts.en.md).
- If another Team Harness in sandbox mode is installed under the same user, agents in direct mode can read its credentials too. To keep them apart, install it under another user.

## Switch modes

Once Team Harness is installed you can switch between the two modes without reinstalling:

1. Open "Bots" in the admin console, click "Settings" of the bot, expand "Advanced settings" and click the button to switch to direct mode or sandbox mode.
2. Read the effects listed on the page and fill in the settings: how to sign in for direct mode, or an API key for sandbox mode. If the first bot was switched before, its earlier settings are filled in when you switch back. It switches once verified.
3. When the page says "The changes are in effect", the new mode is in use. The service need not be restarted. Running tasks finish in the old mode.

It only switches after the new mode is verified. If you cancel or verification fails, the old mode is not affected. If this machine cannot run the sandbox, what is missing is listed under "Service status", and direct mode stays in use.

- **Code platforms**: if direct mode uses this machine's git login and no credential was entered, add one under "External tools" after switching to sandbox mode. The page lists the repositories concerned.
- **What is kept**: logins, API keys and connected systems, and the model and account of the first bot in both modes. The Feishu configuration, members and task records are shared; existing threads start a new conversation.
- **While direct mode is in use**, agents can read the credentials of sandbox mode and the task records of every group, and can change the data of Team Harness. Delete credentials that should not be read with `team-harness key remove <name>` before you switch. After switching back to sandbox mode, check the access of members, groups and repositories.
- **The network line** is shared by both modes and can be [set for each bot](line.en.md#set-it-for-each-bot).

## Install

1. To use this machine's login, or Pi: install `claude`, `pi` (1.11 or later) or `agy` (1.6 or later), sign in and make sure it works in a terminal. If it is missing, the wizard installs it. For a separate Claude account you need not install anything.
2. Install Team Harness as in the [installation guide](install.en.md), with `./install.sh --no-start`. Direct mode does not need bubblewrap, socat or ripgrep. On Linux, the [shared environment](environment.en.md) needs bubblewrap and uidmap, and without them this machine's tools are used; [connecting members' computers](computers.en.md) needs bubblewrap.
3. Start the setup wizard:

```bash
team-harness --direct                       # with Claude Code
team-harness --direct --agent pi            # with Pi
team-harness --direct --agent antigravity   # with Google Antigravity
```

The next steps are the same as in sandbox mode: connect Feishu, a code platform and the Harness repository. You need not enter a working directory: each thread gets its own new directory, with the connected repositories listed in `projects/README.md`. The agent takes one out into `projects/` when it needs it. Projects created from scratch are there too; the service stores them and other threads can use them as well.

You can also just run `team-harness` and choose direct mode in the model step, along with the agent and how to sign in. The wizard makes one real call to check that the agent is signed in.

Starting is the same as in sandbox mode: `team-harness start` or `team-harness service install`. Installing the service keeps the `PATH` of the current terminal, and restarting it from another terminal [keeps the existing environment variables](install.en.md#environment-variables-of-the-service). If you need others, name them in `config.json`, for example `"direct": {"env": ["ANTHROPIC_API_KEY"]}`, and run `service install` in a terminal that has them.

By default tasks do not open windows on the desktop of this machine. To let agents use desktop apps, add the desktop's environment variables to `direct.env`, for example `["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CURRENT_DESKTOP"]`, and run `service install` in a terminal on the desktop. This is only needed on Linux.

If the agent has to reach its model through a given VPN or ISP, see [Network line](line.en.md).

## Use what the team has connected

[Repositories](access.en.md#connect-a-code-platform), the [shared environment](environment.en.md) and [connected systems](tools.en.md) use the same configuration as sandbox mode and are managed on the same pages.

- **Repositories**: each thread has a list of the connected repositories, and the agent takes one out when it needs it. If git is already signed in on this machine, you can choose "Use this machine's git login" in the code platform step and only enter the addresses of the repositories, without a separate credential.
- **Credentials**: for connected repositories and systems, the service uses the team's credentials, and this machine need not be signed in. If the team's credential has no access, or the system is not connected, this machine's own login is used.
- **Tools**: on Linux, the commands installed by `env/setup.sh` work directly. If two have the same name, the one from the team's script comes first; for `git`, `curl` and other commands of the system, this machine's are used. The two kinds see different system directories; see [The shared environment in direct mode](platforms.en.md#the-shared-environment-in-direct-mode).
- **Installing software**: `sudo apt install` installs on this machine. If `sudo` needs a password here, it only installs into the current thread.
- **Tools that come with the Claude account**: Notion, Figma and others that the owner of the account connected on claude.ai can be used in tasks by default. Every member who can use the bot can read and write their content through it, without approval. If you do not want this, turn off "Tools of the Claude account" under the bot's "Advanced settings". This machine's MCP servers and connected external tools are not affected. Turn it on again before you roll back to a version without this switch.
- **Writing** needs no approval; it runs and is recorded. Sensitive repositories, and systems limited to certain groups, are still only available in those groups.

<img src="../assets/en/account-tools.png" alt="Advanced settings of a bot: the tools of the Claude account can be turned off">

### Background tasks

Ask the agent in a thread to run something "in the background": a command that takes hours, or a web service. The end of the task and restarts or updates of Team Harness do not affect it.

- **Commands**: when one ends, the task continues by itself and reports the result. It runs for at most 12 hours by default. A restart of the machine interrupts it, and it is not run again automatically.
- **Web services**: the address is shown on the card. One runs for 24 hours by default and is started again if it exits with an error or the machine restarts. If it should always run, say "keep it running with no time limit" in the thread.
- **Who can reach it**: Team Harness adds no sign-in or access control; the service has to do that itself. If it listens on `0.0.0.0`, everyone who can connect to the port can open it. If the machine has a public address, make sure the firewall does not let the port through.
- **Stopping and extending**: click "Stop the service" or "Stop and cancel" on the card, or say so in the thread. Except for web services without a limit, the longest is 7 days; after that, ask for it again in the thread. A thread can have at most 3 at a time.
- **Admins** see the requester, address, expiry and log of every command and web service under "Background tasks" in the admin console and can stop them. Click the expiry of a web service to extend it or remove the limit, without interrupting it. After stopping one, the original task does not continue by itself.
- They use the commands and logins of this machine, not the shared environment or the team's credentials, and do not use the [network line](line.en.md).
- Stopping or removing the Team Harness service stops all background tasks.

<img src="../assets/en/background.png" alt="Background tasks in the admin console: name, address, state, requester, thread and expiry">

This needs Linux with systemd 249 or later (Ubuntu 22.04 and up). Otherwise `team-harness doctor` explains why it is not available.

### A fixed working directory

To have all threads use one existing directory, start with `team-harness --direct --dir ~/work/shop`. Repositories are then not added and nothing is cleaned up automatically, and threads that change the same file at the same time affect each other.

## Sign in to a separate Claude account

This uses its own Claude Code, independent of the Claude Code on this machine: changing the account or signing out on one side does not affect the other. It does not use this machine's personal rules, MCP servers, hooks, or environment variables starting with `ANTHROPIC_` or `CLAUDE_`.

1. In the model step, choose direct mode and Claude Code, then "Sign in to a separate Claude account" under "Claude account".
2. Copy the sign-in link, open it in a browser on any device and authorize it, then paste the authorization code back. You can also open it directly in this browser.
3. It is ready once verified. Later you can view it, sign in again or sign out under "[Model accounts](accounts.en.md)" in the admin console. Signing in again takes effect immediately, without restarting the service.

You can also do this in a terminal. Everything after `claude` is passed to Claude Code as is:

```bash
team-harness claude auth login                       # sign in or change the account
team-harness claude auth status --text               # see the account and when it expires
team-harness claude mcp add --scope user <...>       # add an MCP server
team-harness --account <name> claude auth status      # with several accounts, choose which one
```

The official Claude Code program handles the sign-in and stores the credential in the account's directory inside the data directory. Team Harness neither reads nor stores it. Authorized members can have an agent read it. Changing the account takes effect immediately, and existing threads continue their conversation. When its quota is used up, a [backup account](accounts.en.md#backup-accounts) can take over.

If you need a given VPN or ISP exit, enable the [network line](line.en.md#signing-in-to-a-separate-account) before you sign in. Signing in and renewing then use the line; the browser that opens the sign-in link has to use the same exit on its own.

**A personal subscription is only for the owner of the account.** If several people share a bot, use sandbox mode with an API key, or, with this machine's login, pass in `ANTHROPIC_API_KEY` through `direct.env`. See the [terms of Anthropic](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

## Use Google Antigravity

This runs Google's official command line `agy`. If it is missing, the wizard installs it with the [official install script](https://antigravity.google/docs/cli/install), about 380 MB. On Linux it needs glibc, so Alpine is not supported.

**Direct mode only.** The sign-in of a Google account may only be used by the official program, while in sandbox mode Team Harness forwards the model requests. Antigravity therefore does not appear in the form for sandbox mode, and configuring it that way in `config.json` or on the command line is an error. When a bot that uses Antigravity switches to sandbox mode, you choose another agent; it comes back when you switch back.

<img src="../assets/en/antigravity.png" alt="Direct mode in the setup wizard: Antigravity chosen among Claude Code, Antigravity and Pi, signing in to a separate Google account">

1. In the model step, choose direct mode and Antigravity, then "Sign in to a separate Google account" under "Google account".
2. Copy the sign-in link, open it in a browser and authorize it, then paste the authorization code back.
3. It is ready once verified. Later you can view it, sign in again or sign out under "[Model accounts](accounts.en.md)".

The separate account is independent of this machine's `agy`. The official program stores the credential in the account's directory inside the data directory, and Team Harness does not read it. You can also choose to use the login and settings of this machine's Antigravity.

- **The quota of a personal account is only for its owner and must not be shared.** See the [terms of Google](https://antigravity.google/terms).
- A separately signed-in account cannot be used to [take over a session in a terminal](install.en.md#take-over-a-session); continue in the thread. With this machine's login it can.
- Choose the model under "Model" in the list of bots.

## View and change models

<img src="../assets/en/model-effort.png" alt="Clicking a model in the list of bots: the available models, thinking effort and context window">

Click a model under "Bots" in the admin console to see the available models, thinking effort and context window. Choosing one changes it: a real call is made first, and it is saved only if that works; otherwise the setting stays as it was. It takes effect immediately, and running tasks keep the old model. Agents and accounts are chosen the same way, and all of them can also be changed on the settings page of the bot.

- "Default" uses the agent's own setting.
- If a model is not in the list, expand "Use a model that is not listed" and enter its name.
- "Thinking effort" decides how much the model thinks before it answers. Higher is slower and uses more quota. Each bot has one level; with "Default" the agent and model decide. Levels that are not supported are not saved.
- "Context window" decides how long a conversation gets before its older parts are compacted. A larger window remembers more, but every step rereads more and uses more quota. See the table below.
- With the [network line](line.en.md) enabled, reading the list and verifying both use the line. If the line is down they fail instead of using this machine's network.

The model each task really used is recorded on its page and under "Usage".

In the configuration this is `"direct": {"model": "sonnet", "effort": "high"}`; for sandbox mode it goes under `model`. Pi uses the form `provider/model`, such as `anthropic/claude-sonnet-5-5`, and Antigravity the names from the list. After changing the agent, choose again. The thinking effort can be `low`, `medium`, `high`, `xhigh` or `max`; Pi also has `off` and `minimal`.

The context window is `context` in the configuration, in tokens, such as `"context": 200000`, from 100000 to 1000000. Compaction starts slightly before that length; with 400,000, for example, Claude Code compacts at about 367,000.

| Agent | With "Default" | With a given size |
|---|---|---|
| Claude Code | Up to 400,000, or the model's own limit if smaller; 200,000 for models it does not recognize (such as GLM or Doubao); in direct mode, a compaction window already set for this machine's Claude Code comes first | The given size, up to the model's limit |
| Pi | 128,000 in sandbox mode; in direct mode up to 400,000, or the model's own limit if smaller | The given size in sandbox mode; in direct mode up to the model's limit |
| Antigravity | Its own default, about 260,000, which may change with its version and the model | The given size, or its default if that exceeds the model's limit |

For models Claude Code does not recognize, and for Pi in sandbox mode, Team Harness cannot know the model's limit. If it is lower than the default above, choose a smaller window, or long conversations will fail.

## Authorize members

Using bots and managing them are authorized separately:

| | Use bots | Authorize others, receive notices |
|---|---|---|
| Authorized member | Yes | No |
| Admin | Yes | Yes |

When a member who is not authorized mentions the bot in a group, the admins receive a private card; after they click "Authorize", the task continues by itself. You can also authorize members under "Overview" in the admin console and withdraw it under "Members".

To make someone an admin, open their page under "Members" and choose "Make admin", or run `team-harness admin add feishu:on_xxx`.

Because there is no sandbox, authorized members can still have an agent read and change the data on this machine, including these authorizations.

## Differences from sandbox mode

Everything in sandbox mode is available in direct mode. The table only lists differences in restrictions and in this machine. For tools, files and networks see [Environments](platforms.en.md); for members' computers see [Connect your own computer](computers.en.md#differences-between-the-two-modes).

| | Sandbox mode | Direct mode |
|---|---|---|
| Who can use it | Members of enabled groups | Admins and authorized members; groups need not be enabled |
| Writing code and to systems | By the access of the requester, with approval where it is missing | Runs directly |
| Files, commands and logins of this machine | Not available | Available |
| Credentials | Agents cannot read them | Not handed to the agent, but it is able to read them |
| Records | All outgoing requests | Task records, usage as reported by the agent, and requests that use the team's credentials |
| Comparing notes | Supported | Not supported, because reading only cannot be guaranteed during the comparison |

## Known limits

- Programs that ignore the proxy environment variables or bring their own certificates cannot use the team's credentials, only this machine's logins. Connected hosts do not support WebSocket or HTTP/2.
- Programs built with the compilers of the shared environment may not run directly on systems older than Ubuntu 24.04.
- All threads share the home directory, so tools and caches installed there affect each other.
- Stopping a task ends the agent and every process it started, except background processes detached from it, for example with `nohup`. Stopping the system service cleans them up.

<!-- English version of docs/guides/direct.md at bfd94dd22c5e -->
