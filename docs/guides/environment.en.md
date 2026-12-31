# Shared environment

> One set of tools and system configuration for all threads. It comes with common tools, and the team maintains it with a script in the Harness repository. Once built, it is ready in every new thread. Linux only, in sandbox mode and direct mode. For a comparison with other ways of running, see [Environments](platforms.en.md).

## Configure it

It works without configuration. The default setup script contains:

- **Command-line tools**: `gh`, `lark-cli` (Feishu), `jq`, `rg`, `sqlite3`, `rsync`, `tree`, `less`, `file`, `zip`, `unzip`
- **Office documents**: reading and writing Excel, Word and PowerPoint, reading PDF
- **Data analysis**: `pandas`, `matplotlib`, with Chinese text in charts
- **Languages**: Node.js 26 (`npm`, `pnpm`, `yarn`), Python 3.12 (`pip`, `uv`)
- **Build tools**: `gcc`, `g++`, `make`
- **Browser**: Playwright and headless Chromium with Chinese fonts, for opening pages, screenshots and end-to-end tests

The end of the script lists optional parts: Go, Java, PostgreSQL and Redis, LibreOffice (to convert Office documents to PDF), and image, audio and video processing. Remove the `#` at the start of those lines to enable them. Agents can also install what is not enabled for one thread; PostgreSQL and Redis, for example, take about half a minute.

To add or remove tools, change `env/setup.sh` on the default branch of the Harness repository. After merging, it is rebuilt in the background. New Harness repositories already contain this file. An existing repository without it uses the default script; see [default-setup.ts](../../src/config/default-setup.ts). When Team Harness is updated, changes to the default script are merged into this file and the team's changes are kept; see the [installation guide](install.en.md#update-and-roll-back).

An agent can make the change too: mention the bot in a thread with "add dig to the shared environment", and it opens a PR on the Harness repository. Check the script before merging, because it then applies to all threads. The agent needs write access to the Harness repository; without it, it gives you the complete script in its answer. If the Harness repository is stored on this machine there are no PRs; the agent's push takes effect once an admin approves it.

When writing the script:

- It runs as root in a fresh Ubuntu 24.04. You can install in any way and change system configuration.
- Threads in sandbox mode do not use the tools of this machine, so keep the common tools in the script. The agent programs and git come with Team Harness and need not be installed.
- Give version numbers; otherwise each rebuild may give a different result.
- If you do not need the browser or Office documents, delete those parts to save build time and disk space.
- All threads can see the environment, so do not put secrets or sensitive content in it. The build cannot use any credentials and can only reach public websites.
- Environment variables in `/etc/environment` and `~/.profile` apply in threads.
- Leave the file empty to disable the shared environment. Threads then use the tools installed on this machine.

The first build of the default environment downloads about 600 MB and takes about 2.3 GB of disk space. It usually takes a few minutes, depending on the network. "Overview" in the admin console shows that it is being built and refreshes when it is done. Run `team-harness doctor` to see when it was built or why it failed.

<img src="../assets/en/environment-building.png" alt="Overview in the admin console: the shared environment is being built">

## Use it

- Each thread has its own copy. Agents can install, change or delete any software in it. This only affects that thread and is kept for its later messages.
- For tools every thread should have, change `env/setup.sh` with a PR. Removing something from the script removes it from the environment.
- New threads use the latest environment; threads in progress keep theirs.
- After 30 days without use, a thread's working directory and the software installed in it are cleaned up, while the conversation is kept. When you use it again, the latest code and environment are prepared and the card says so. Push changes you want to keep.
- If a build fails, the previous environment stays in use. The script is rebuilt every week to get security updates.

## Limits

The first two only apply to sandbox mode. For direct mode, see [Use what the team has connected](direct.en.md#use-what-the-team-has-connected).

- Threads can only use HTTP and HTTPS. Tools such as `ping`, `dig` and `nmap` can be installed but cannot reach outside addresses.
- `sudo` in a thread is only for installing software and does not give real root access. Start services that want their own system user as the current user instead.
- Taking over a session with `team-harness takeover` uses the environment of this machine, without the tools installed in the thread.
- Until the first build is done, threads use the tools installed on this machine. If the system restricts user namespaces it cannot be built; see [Notes](platforms.en.md#notes).
- Without a Harness repository, the shared environment is not used.

<!-- English version of docs/guides/environment.md at 9fdc3c71440a -->
