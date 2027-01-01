<div align="center">

<img src="docs/assets/readme/logo.svg" width="72" height="72" alt="">

<h1>Team Harness</h1>

**One AI agent for the whole team, in your group chat.**

Mention it in Feishu (Lark). It reads the code, fixes the bug and opens the PR.<br>
The agent runs on your own machine, never holds a credential, and asks the owner or an admin before writing to anything the requester has no access to.

[![License: MIT](https://img.shields.io/badge/license-MIT-171717)](LICENSE)
![Runs on Linux, macOS and Windows](https://img.shields.io/badge/runs_on-Linux_%7C_macOS_%7C_Windows-171717)
![Agents: Claude Code, Pi, Antigravity](https://img.shields.io/badge/agents-Claude_Code_%7C_Pi_%7C_Antigravity-0b62c4)

[Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) · [Security](#security) · [Documentation](#documentation) · [中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-en-dark.gif">
  <img src="docs/assets/readme/hero-en-light.gif" width="880" alt="In a group chat, a tester reports that the order list loses an order. A product manager asks Team Harness for the cause, and it names the line. Asked to fix it, it finds that the product manager has no write access, and the repository owner gets an approval card in a private chat. After one click on Approve once, the fix is pushed and a PR is opened.">
</picture>

<sub>Illustration, with the wording of the built-in demo.</sub>

</div>

> [!NOTE]
> The project is at an early stage. Until 1.0, commands and settings may change between versions; updates keep your data and permissions. See the [roadmap](ROADMAP.md) (in Chinese) for what comes next.

## Why Team Harness

Coding agents are built for one person at one terminal. Once a team shares one, new questions come up:

| When a team shares an agent | With Team Harness |
|---|---|
| Whose access does it use? | That of the person asking. The group decides what can be read, the person decides what can be written |
| What if someone has no access? | The owner or an admin gets a card and approves with one click, for this task only |
| Where are the tokens and keys? | Outside the sandbox. A gateway adds them to each request as it leaves |
| Who teaches it how the team works? | Everyone. Corrections become notes that later tasks can use, with the name of who taught them |
| What did it do, and what did it cost? | Every task, approval and token is recorded by person and by group |

It is made for teams of 5 to 50 people, including those who never open a terminal.

## Quick start

**Look around first.** The demo has made-up data and needs no account and no API key:

```bash
git clone https://github.com/milesradford99/team-harness
cd team-harness
npm ci && npm run demo:web
```

To watch a bug being reported, fixed and approved from start to finish, run `npm run demo:play`. It also needs `ripgrep` and Go.

**Install it for your team.** You need a Linux machine or a Mac, and an ordinary user account. [On Windows](docs/guides/install.en.md#install-on-windows), run `install.ps1` instead:

```bash
git clone https://github.com/milesradford99/team-harness
cd team-harness
./install.sh
```

The setup wizard opens in the browser and asks for two things: a model and Feishu. It creates the Feishu app and the first group for you. Then mention the bot and give it a task.

- **Node.js**: 22.21 or later in version 22, 24.14 or later in version 24, or 26 and later. The install script downloads a copy if yours does not match; the demo needs it installed.
- **No public IP address** is needed.
- **No API key yet?** The wizard can run a small local model to try it with (with 16 GB of memory).

System dependencies, remote installation and upgrades are in the [installation guide](docs/guides/install.en.md).

## Features

<table>
<tr>
<td width="42%" valign="middle">

### Approvals with one click

When access is missing, the owner or an admin sees who is asking, for which task, and exactly what will run. **Approve once** covers this task only and is withdrawn when it ends.

[Manage access →](docs/guides/access.en.md)

</td>
<td width="58%"><img src="docs/assets/readme/approvals-en.png" alt="Two approval requests in the admin console: writing to a repository, and an SQL statement shown in full, each with the buttons Approve once, Reject and Approve long-term"></td>
</tr>
<tr>
<td valign="middle">

### It learns from the whole team

Correct it once and it records a note. The next person gets the right answer, and sees whose note it was. Notes, rules and skills live in your own git repository, and a good note can become a team rule through a PR.

</td>
<td><img src="docs/assets/readme/notes-en.png" alt="A developer corrects the bot in the group and it records a note. A product manager later asks a similar question and gets the right answer, with the name of the developer who taught it"><br><sub>Illustration.</sub></td>
</tr>
<tr>
<td valign="middle">

### Many tasks at once, on computer or phone

Work runs in the background, each task in its own thread. The task page collects what needs you: questions, approvals and results, on a computer or phone on the same internal network.

[Task page →](docs/guides/tasks.en.md)

</td>
<td><img src="docs/assets/en/tasks-phone.png" alt="Four screens of the task page on a phone: to do, answering a question, looking at a result, and an approval in dark mode"></td>
</tr>
<tr>
<td valign="middle">

### Know what it costs

Tokens and cost by model, person, group and day. Every task keeps its full record: what was asked, what was done and what was approved.

</td>
<td><img src="docs/assets/readme/usage-en.png" alt="The usage page: tasks, tokens, cache hit rate and cost, with a chart of tokens per day"></td>
</tr>
</table>

**And also**

- **[Your systems](docs/guides/tools.en.md)**: GitHub, GitLab, Gitee, Feishu Docs, Notion, Slack, AWS, Alibaba Cloud, Tencent Cloud, Grafana, PostgreSQL, MySQL and more, plus your own scripts and MCP servers.
- **[Scheduled tasks](docs/guides/schedules.en.md)**: "Every day at 9 am, summarize yesterday's commits" is all it takes.
- **PRs are followed up**: on GitHub, reviews, failed checks and conflicts are handled until the PR is merged or closed. It is never merged automatically.
- **[Members' computers](docs/guides/computers.en.md)**: a task can continue on someone's own Mac, Windows or Linux computer, with their consent.
- **[Several bots](docs/guides/feishu.en.md)**: each with its own agent, model and account. Claude Code and Pi run in the sandbox or directly, Google Antigravity only directly.
- **English and Chinese**: the admin console, messages, cards, task page and command line.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/how-en-dark.png">
  <img src="docs/assets/diagrams/how-en-light.png" width="960" alt="How a task runs. 1: someone gives Team Harness a task in a Feishu group or private chat. Team Harness runs on your machine; it answers simple questions, splits work into tasks that run side by side, and brings the team's rules, skills and notes. 2: it starts an agent, Claude Code or Pi, in a sandbox without credentials. 3: every request of the agent goes to the gateway, the only way out, which checks who asked, which resource it is, and whether it reads or writes. 4: if access is held, the gateway adds the credential and sends the request to models, code platforms or your systems; public websites are read-only. If write access is missing, the owner or an admin gets an approval request, and the task continues once it is approved. 5: the result comes back as a reply in Feishu.">
</picture>

The agent has a free hand inside the sandbox, and the gateway is its only way out. That is why it can work without asking about every command, while a push that the requester is not allowed to make still needs the owner's or an admin's approval. More in the [architecture](docs/architecture/README.en.md).

One person, or a small team with full trust, can choose [direct mode](docs/guides/direct.en.md) instead. It has no sandbox and no approvals.

## Security

In sandbox mode, Team Harness guarantees two things: **credentials do not enter the sandbox, and nothing can be written without access.** The [rules behind this](docs/architecture/invariants.en.md) are each covered by tests.

- **The whole agent process is in the sandbox**, without a network of its own, so it does not need to ask about each command.
- **Every turn has its own proxy.** A channel between processes decides who a request belongs to, and nothing in the request can claim otherwise.
- **Credentials are only added to the headers, outside the sandbox.** With a GitHub App, they are issued as needed and never cover more than the access of that turn.
- **Requests with a credential only go to listed addresses.** Connecting a system automatically attacks its configuration with altered addresses to look for gaps.

The threats, the path of a request, the main trade-offs and how it is tested are in [Sandbox and gateway: the security design](docs/architecture/security.en.md).

It does not promise more than that. For example, a prompt injection could send out what the agent has read through a request that is allowed, and direct mode protects neither credentials nor access. The accepted risks are listed with the reasons in [security goals](docs/decisions/security.md) (in Chinese).

To report a vulnerability, see [SECURITY.md](SECURITY.md). Please do not open a public issue.

## FAQ

<details>
<summary><b>How is this different from running Claude Code myself?</b></summary>

It does run Claude Code. Team Harness adds what a team needs around it: a shared entry in the chat, access per group and person, approvals, shared notes, and records. If you work alone, Claude Code by itself is simpler.

</details>

<details>
<summary><b>Does it work with Slack or Teams?</b></summary>

Not as a place to chat: tasks are given in Feishu (Lark). Agents can already use Slack as a tool.

</details>

<details>
<summary><b>What leaves my machine?</b></summary>

Conversations and web searches go to the model provider you choose, messages go through Feishu, and agents can read public websites. Records, credentials and settings stay on your machine.

</details>

<details>
<summary><b>Can the team share a Claude subscription?</b></summary>

A personal subscription is only for the owner of the account. If several people share a bot, use an API key billed by usage, which is also the only kind sandbox mode works with. Direct mode can sign in to a Claude account, for its owner only. See [model accounts](docs/guides/accounts.en.md).

</details>

<details>
<summary><b>Does it run on Mac and Windows?</b></summary>

Yes. The [installation](docs/guides/install.en.md) sets up a Linux virtual machine of its own and runs the service in it. The computer has to stay on and awake. Members can also connect their own Mac, Windows and Linux computers.

</details>

## Documentation

| | |
|---|---|
| **Set up** | [Installation](docs/guides/install.en.md) · [Connect Feishu](docs/guides/feishu.en.md) · [Model accounts](docs/guides/accounts.en.md) · [Environments](docs/guides/platforms.en.md) · [Direct mode](docs/guides/direct.en.md) |
| **Use** | [Task page](docs/guides/tasks.en.md) · [Scheduled tasks](docs/guides/schedules.en.md) · [Members' computers](docs/guides/computers.en.md) |
| **Manage** | [Access](docs/guides/access.en.md) · [Tools and systems](docs/guides/tools.en.md) · [Shared environment](docs/guides/environment.en.md) · [Network line](docs/guides/line.en.md) |
| **Understand** | [Architecture](docs/architecture/README.en.md) · [Security design](docs/architecture/security.en.md) · [Sessions and storage](docs/architecture/sessions.en.md) · [Invariants](docs/architecture/invariants.en.md) · [Design principles](docs/design.en.md) · [Verified findings](docs/evidence.en.md) · in Chinese: [modules](docs/modules/), [decisions](docs/decisions/README.md) |

## Development

```bash
npm ci
npm run demo:play    # the whole flow with a simulated model, checked step by step, in about half a minute
npm run verify       # the checks to run before pushing
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report a problem and open a PR. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

<details>
<summary><b>All commands and what the tests need</b></summary>

```bash
npm run demo:web            # demo of the admin console with simulated data; add -- --new for the setup wizard
npm run demo                # the flow of demo:play step by step in the terminal; add -- --feishu <App ID> to use the real Feishu
npm run test:prepare        # once per machine: downloads agy for the tests, about 110 MB
npm test                    # all tests, a few minutes, without internet access or downloads
npm run th -- <command>     # run a team-harness command from source
```

- **The full tests** need Linux, `bubblewrap`, `socat`, `ripgrep`, `uidmap` and Go, and an ordinary user. On Ubuntu 24.04 user namespaces have to be allowed; see the [CI configuration](.github/actions/setup/action.yml).
- **`demo` and `demo:play`** need `ripgrep` and Go. They contain three example repositories with known problems ([`test/fixtures/`](test/fixtures/)); the code platform and operations platform are simulated on this machine. To use a real model, set `TH_MODEL_KEY` and add `-- --real`; this costs money.

</details>

## License

[MIT](LICENSE). The icons and dependencies keep their own licenses; the Claude Agent SDK is covered by [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). See also [third-party licenses](THIRD_PARTY_LICENSES.md).

<!-- English version of README.zh-CN.md at 03a40afaed7f -->
