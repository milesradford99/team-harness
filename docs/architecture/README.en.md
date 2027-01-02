# Team Harness architecture

> Written from the **architect's point of view**: what the system is, which modules it has, how they interact, and which rules hold across modules. How each module works inside is described in [docs/modules/](../modules/).
> Only what exists is described; what does not is on the [roadmap](../../ROADMAP.md). Decisions are in the [decision table](../decisions/README.md), hard rules across modules in the [invariants](invariants.en.md), the reasons behind the design in the [design principles](../design.en.md), and the outside facts it rests on in the [verified findings](../evidence.en.md). Module documents, decisions and the roadmap are in Chinese.

## Purpose

**Team Harness is an open-source service installed on one machine. The whole team, including QA and product people outside engineering, mentions or messages the same agent in Feishu. It feels like running an agent with all permissions bypassed in a directory full of repositories, except that credentials are never in its hands: an admin decides per group what it can see, the access of the requester decides what it can do, and every outgoing request passes through the service. The team's rules, skills and notes live in a git repository they maintain together.**

It solves two problems:

- **Everyone keeps their own agent, and nobody knows what to expect from it.** Either no one takes the time to teach it, or everything new gets stuffed into it. With one shared agent, using it and improving it help each other.
- **Once it is shared, access is hard to manage.** The identity in the chat does not reach the place where commands run, so it is unclear who is acting and what they may do.

The focus is therefore on the team: notes that grow out of real use and can be compared, reading limited by group, writing allowed by person and resource, and finding someone who can approve when access is missing. It is for teams of 5 to 50 people. It is not a multi-tenant cloud service.

## Overview

**One service process runs on one machine. A channel hands it messages; sessions run in sandbox-runtime with permissions bypassed; every outgoing request first reaches the gateway of the service. The gateway maps the request to a permission. If it is held, the request goes through; if not, an approval is requested or it is refused. When it goes through, the credential is added only to the headers.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/architecture-en-dark.png">
  <img src="../assets/diagrams/architecture-en-light.png" width="960" alt="Architecture. Entry points: Feishu, the task page, the admin console and the Harness repository, each connected in both directions to the service. The service runs on one machine, outside the sandbox. Channel adapters pass messages to sessions (front desk, tasks, queue). Runners, one per session, start and resume the agent. Every request from the sandbox goes to the gateway and model relay, which maps it to system, resource and read or write, asks policy whether it is allowed, passes th commands to server-side tools, and sends allowed requests to models, code platforms, internal systems and public websites with the credential added only to the headers. When access is missing, policy hands over to approvals, which sends an approval card through the channel adapters. The service also holds state and audit in SQLite, team content, and schedules and waits. The agent runs in one of three places: the sandbox (default, no credentials inside), direct mode (files and logins of this machine, no approvals, authorized members only), or a member's own computer, for tasks of its owner.">
</picture>

When a session starts, the team's rules, skills and notes from the Harness repository are put into its directory together with the repositories its group can read. Each session is hosted by its own runner process, which holds the sandbox and egress proxy of that session and passes every request to the service for a decision. This is how the gateway knows which session a request comes from and who the requester is. Model requests go through the model relay, which adds the key and records usage. Agents use their own tools plus one command, `th`: what the sandbox cannot do (databases, MCP, fixed operations on internal systems) the service does for them in another sandbox ([D-79](../decisions/tools.md)).

There can be several **bots**, each with its own Feishu app, agent, model and run mode, with separate conversations and keys ([D-88](../decisions/bots.md), INV-19). There are two run modes. The default is the sandbox, which this page describes. [Direct mode](../guides/direct.en.md) has everything the sandbox has plus this machine, and is only for people who are authorized ([D-86](../decisions/bots.md)).

**Security goal**: credentials do not enter the sandbox, and nothing can be written without access. The remaining risks are written down and accepted ([D-38](../decisions/security.md)). Threats, the path of a request and the trade-offs are in [sandbox and gateway](security.en.md). How threads are kept apart, where data is stored and how long it is kept are in [sessions and storage](sessions.en.md). Which branch can be pushed to is governed by the protection rules of the code platform.

**Where checks happen:**

1. **The network layer is the security boundary.** The gateway is the only way out of a session. It maps a request to a permission (system + resource + read or write) by its address and method, and asks policy whether the requester has it. If so the request goes through; if write access is missing it is refused and an approval is requested; if it cannot be mapped it is refused. Differences between platforms exist only in the configuration ([D-54](../decisions/permissions.md)). Credentials are only added to headers. A refusal returns 403 with the reason; clients such as git do not show it, so a PostToolUse hook adds it to the tool result. After the permission check there is one more hook, not installed by default, that can only be stricter ([D-56](../decisions/permissions.md)).
2. **The hooks of the Agent SDK are only for convenience.** They run in the runner outside the sandbox and cannot be changed from inside. They only see the command as a string and miss it when it is written differently, so they are not used to block anything.
3. **Public websites can be read by default**, without credentials, only with GET, HEAD, OPTIONS and git fetches, and only on public domains. Groups that can read sensitive resources only get the built-in public development sites ([D-60](../decisions/permissions.md)).

## Module map

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/modules-en-dark.png">
  <img src="../assets/diagrams/modules-en-light.png" width="960" alt="Module map, arrows in words. channels → session: messages. task-page → session: actions. session → executor: a turn. executor → computers: a turn on a member's computer. executor → gateway: every outgoing request. gateway → policy: is it allowed. gateway → tools: the th command. tools → executor: starts a tool process. tools → policy: is this action allowed. session ↔ policy: group access and approvals. session ↔ memory: notes. config → memory: rules, skills and notes. config → gateway: credentials. brain puts the modules together; contracts holds only types; lang is the language of the interface, for every module.">
</picture>

| Module | Responsible for | Documents |
|---|---|---|
| channels | Turning Feishu, the terminal and other channels into the spaces, threads, messages and identities the core knows; rendering cards | [channels.md](../modules/channels.md) |
| session | A thread is a session; turns, queues, one writer at a time; the front desk; waiting; scheduled tasks; background tasks | [session.md](../modules/session.md), [front.md](../modules/front.md), [waits.md](../modules/waits.md), [schedules.md](../modules/schedules.md), [background.md](../modules/background.md) |
| executor | Runner processes, the sandbox around the whole process, session directories, cleaning up processes; drivers for the agents; the shared environment | [executor.md](../modules/executor.md), [agents.md](../modules/agents.md), [environment.md](../modules/environment.md) |
| gateway | Deciding each request, adding credentials to headers, model relay and usage, the network line | [gateway.md](../modules/gateway.md), [line.md](../modules/line.md) |
| tools | Declaring, listing and calling server-side tools | [tools.md](../modules/tools.md) |
| policy | Subjects, read and write access, where access comes from, approvals, audit | [policy.md](../modules/policy.md) |
| config | Storing configuration and credentials, the Harness repository, the setup wizard and admin console, the command line, deployment | [config.md](../modules/config.md), [reload](../modules/reload.md), [runtime problems](../modules/problems.md) |
| computers | Members' own computers: the entry port, pairing, disconnecting and reconnecting, running a turn there | [computers.md](../modules/computers.md) |
| host | With the service on a Mac or Windows computer, the program outside the virtual machine: starting and stopping it, addresses, ports, updating itself; runs on its own, not in the diagram | [host.md](../modules/host.md) |
| task-page | The task page: sign-in, encryption, port and web page | [task-page.md](../modules/task-page.md) |
| lang | The language of the interface: English in the code with Chinese translations, for every module | [lang.md](../modules/lang.md) |
| memory | Notes: collecting, turning off, levels, authors, comparing, promoting to rules | [memory.md](../modules/memory.md) |

**Contracts** are the only way modules may interact, and changing one is up to the maintainer ("决策权限" in [AGENTS.md](../../AGENTS.md)). The types in `src/contracts/` are authoritative; the documents only explain why they are designed that way. Each module is a directory under `src/`. Feature modules do not import each other; `src/brain/` puts them together. `scripts/governance/modules.ts` checks this.

1. Channel adapters (channels and session): see [channels.md](../modules/channels.md).
2. Executors (session and executor): run a turn, clean up what is left. The IPC between service and runner is internal to the executor. It is a trust boundary: which session a request belongs to is decided by this channel alone (INV-07).
3. Egress decisions (executor, gateway and policy): session, requester of the turn, method, address and headers in; allow or refuse out, without seeing the body (`egress.ts`). The gateway turns this into "read or write which resource" and asks policy, which only looks at the relations; when write access is missing it also requests approval (`policy.ts`).
4. Access in threads (policy, session, channels; `access.ts`, `channel.ts`): session asks policy whether a group or a private chat can be used and what it can read, tells it when a turn starts and ends, and sends approval cards privately to those who can approve. The channel only renders cards and reports who clicked what.
5. Session content (config, memory and session, executor; D-58, D-59): config takes rules, skills and note files from the Harness repository (`harness.ts`); memory decides which notes to include and handles writing and comparing notes (`notes.ts`); session asks for them once at the start of a thread and uses them until it ends, with the personal level following whoever is speaking; the executor puts them in the session directory. They are only text and carry no access.
6. Repositories a session can use (session, config and executor; `repos.ts`): in every turn session tells config what the group can read, config gives the mirrors and updates them after they are used, and the executor writes the list and lets the sandbox read only these mirrors. The agent takes out the ones it needs (D-127).
7. Server-side tools (tools and executor, session; `tools.ts`): starting a tool process, and the list agents see. Access still goes through `policy.ts`, and writing carries its parameters.
8. Members' computers (computers and session, executor; `computers.ts`): session asks whether this task of this person may use one, and the executor starts the process there.
9. Tasks that need someone (session and task-page; `inbox.ts`): working out one person's list. Actions go the same way as in the chat.

## Risks across modules

| Risk | Response |
|---|---|
| The Agent SDK and Claude Code change quickly | A minimum supported version is fixed, and CI runs end-to-end scenarios |
| Models other than Claude (such as those on Ark) may be unreliable at Claude Code's tool calls and auto memory | deepseek-v4.1-flash on Ark completed steps 1 to 4 of the [acceptance script](../acceptance.md) in all 3 runs, took notes and turned them into rules correctly, and passed the whole script once ([findings](../evidence.en.md#models-and-quota)). Other models have not been tried (D-66) |
| The service is misled by content injected into a thread or by other people's messages | Write access only goes by the requester of the turn; requests beyond it are refused at the network layer |
| An injection encodes what the agent read into allowed read requests (public websites can be read by default, so it can go to any public host); web search terms go to the model provider; allowed hosts that fetch on request, such as the Go module proxy, can act as relays | Accepted (D-38, D-60). Groups that can read sensitive resources only get the built-in sites and cannot search the web |
| Whoever takes over the machine of the service has every credential | A dedicated account per system, with the least access possible; extra conditions where only an administrator account is available (D-57). Only the system account of the service can read the credential file (D-62). Agents are in the sandbox and cannot read it. Long-term access granted to a person expires after 90 days |

<!-- English version of docs/architecture/README.md at e77d81ca8200 -->
