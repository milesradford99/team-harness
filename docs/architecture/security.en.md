# Sandbox and gateway: the security design

> This page connects the security design that is spread over the modules: what it protects against, what a request passes through, why it is designed this way, how it is tested, and which risks remain.
> The rules that always have to hold are in the [invariants](invariants.en.md). How each part is implemented is described in [executor](../modules/executor.md), [gateway](../modules/gateway.md), [policy](../modules/policy.md) and [tools](../modules/tools.md) (in Chinese). Where the numbers come from and under which conditions is in the [verified findings](../evidence.en.md#sandbox-and-gateway).
> Except for "Other ways to run", this page is about sandbox mode.

**In the sandbox the agent can run any command, but it holds no credentials and has a single way out. Outside the sandbox, three questions are asked about every request: who started it, what it does to which resource, and whether that person may do so in this turn.**

Coding agents usually stay safe by asking "allow this command?" each time. That does not work when a whole team shares one: the person who clicks may not have access, the same command can be written in ways a filter does not recognize, and nobody reads the tenth question carefully. Team Harness therefore does not judge commands. It judges the requests they lead to.

## Security goals

The agent is assumed to be **untrusted**. It may make mistakes, or content in a web page, code or an issue may inject instructions that make it run whatever an attacker wants. Under this assumption, two things are guaranteed ([D-38](../decisions/security.md)):

1. **Credentials do not enter the sandbox.** The agent's environment variables and the files it can read only contain placeholders.
2. **Nothing can be written without access.** The group decides what can be read, and the requester of the turn decides what can be written.

| Threat | Response | Rules |
|---|---|---|
| The agent reads a credential and writes it into an issue, a log or a reply | Credentials are only added to request headers, outside the sandbox | INV-01, INV-11 |
| Checks are bypassed by writing a request differently: altered addresses, forged headers, tunnels that are not HTTP | Only listed addresses are allowed, malformed ones are refused, and connections that cannot be looked into do not pass | INV-02 |
| Someone else's access is borrowed | A channel between processes decides who a request belongs to, whatever the request says; an approval covers one person for one turn | INV-03, INV-07, INV-08 |
| Content of another group or session is read | Every session has its own directory, process space and temporary directory; repositories are opened per group | INV-04, INV-06 |
| Internal networks, services on this machine or cloud metadata are reached | The actual address is checked after the name is resolved; internal systems have to be connected by an admin | INV-02 |
| The agent gives itself access | Access, access configurations and audit records are only in the hands of the service | INV-05, INV-12 |

**What is trusted**: the machine of the service and its admins, the operating system kernel, the sandbox component, the access checks of the code platform itself, and the model provider you choose. Team members are assumed to trust each other for the most part. If some are not fully trusted, read the [accepted risks](#accepted-risks) first.

## The path of a request

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/security-en-dark.png">
  <img src="../assets/diagrams/security-en-light.png" width="960" alt="The path of a request. The sandbox is new for every turn, and the whole agent process runs in it with no prompt per command. It holds placeholders and no credentials, has no network of its own, and cannot see other sessions. Every request goes to the runner: one per turn, outside the sandbox, with a proxy only for this turn. The proxy opens HTTPS, refuses tunnels it cannot look into and names that lead to internal addresses, and adds and removes headers as decided. The runner passes the request, with session and requester, to the gateway in the service. The gateway checks whether the address is well-formed, which resource it is, whether it is a read or a write, and whether it is allowed in this turn. If allowed, it adds the credential to the headers only; if refused, it gives the reason. The decision and headers go back to the runner. Only the service can read the credentials; those of a GitHub App are issued for one repository, read or write. The gateway asks policy and approvals whether access is held: reading goes by group, writing by requester, and an approval is requested if write access is missing. Every decision is recorded in the audit: session, requester, resource, result, reason, name of the credential, approval. The runner sends allowed requests to connected systems, to public websites, which are read-only, or to services on this machine: the model relay, server-side tools and local projects, which accept only a one-time tag from the gateway. At the end of the turn, one-time approvals are withdrawn and all processes are stopped.">
</picture>

As an example, a member without write access asks the agent to push code:

1. The agent runs `git push`. The git in the sandbox has no real credential and can only hand its request to the proxy of this turn.
2. The proxy opens HTTPS and passes the method, address and headers to the service over a dedicated channel. Session and requester come from the channel and are not read from the request.
3. The gateway checks how the address is written and recognizes a **write** to `acme/order`. The first request of a push is a GET, but its parameter says that a push follows, so it counts as a write too.
4. Policy finds that the requester has no write access and creates an approval request. The request is refused with a 403 before it leaves the machine.
5. git only shows the 403, not the reason. When the tool call ends, a hook gives the reason to the agent, which explains it to the requester.
6. The owner of the repository approves it once in a private chat. The service starts a new turn for the requester, and only this turn can write to the repository.
7. On the second push, the gateway has a credential issued that can only write to this repository, and puts it in the headers in place of the placeholder. The agent never touches it.
8. The turn ends, the access is withdrawn and all processes stop. The audit keeps who asked, who approved and which credential was used, by name only.

## Sandbox

The sandbox is built with [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime) (srt), which uses bubblewrap, namespaces and seccomp on Linux.

**The whole agent process is in the sandbox**, not just its command line. File tools, hooks, MCP and subagents are all held by the same boundary, so switching to another tool does not get around it. This is also why the agent can work without a prompt per command. The cost is about 0.26 seconds per command.

| Isolation | How |
|---|---|
| Files | Reading the whole home directory, the data directory and `/tmp` is forbidden first; on the system of this machine, only system directories are left at the top as well. Then the session's own directories and the mirrors of repositories its group can read (read-only) are opened one by one. The agent can only read the team's rules and skills |
| Network | The sandbox has a network namespace of its own without an outside interface. The only connection leads to the proxy |
| Processes | A separate process space without the service and other tasks in it. There are no privileged capabilities, programs cannot raise their privileges, and Unix sockets cannot be created |
| Environment variables | Only variables that are listed are passed in. Credentials are replaced by placeholders, so that tools such as `gh` are willing to send requests |
| System | The [shared environment](../guides/environment.en.md) is on by default: each thread uses a read-only snapshot plus its own layer of changes. Programs changed by a thread only run in the sandbox (INV-13) |

The service also reads and writes the session directory, whose content the agent controls. If the agent placed a link to the database there, the service could overwrite its own data. The service therefore never follows links in session directories, and never runs git configuration that the agent can change outside the sandbox.

### A channel decides who a request belongs to

The gateway has to know whose request it is looking at. The callback of the sandbox component does not say which session it is for, and what a request claims about itself cannot be trusted.

So **every turn starts a runner process**, outside the sandbox, with a proxy that serves only this turn. When the service starts the runner, it ties session, turn and requester to the channel between them ([D-41](../decisions/security.md)). The channel is not passed into the sandbox, and its messages have no field for an identity, so there is nothing to forge.

Whatever goes wrong counts as a refusal: if a decision fails, the channel closes or a message is not understood, the request is not sent. A closed channel also ends all processes of the turn, so no agent keeps running after the service is killed (INV-09).

The cost is about 74 MB of memory per runner, and 0.39 to 0.56 seconds for the first request (0.14 seconds when connecting directly).

### Checks before connecting

The proxy has checks of its own, before and after it asks the gateway:

- **Connections it cannot look into do not pass.** Tunnels that are not TLS, and requests whose Host differs from the target of the connection, are refused. Otherwise one could connect to an allowed host and reach another one inside.
- **It only connects to the address it checked.** A name is resolved once, the result must not be this machine, an internal network or cloud metadata, and that same address is connected to. Checking first and resolving again would leave a gap in which the two results can differ.
- **Decide first, resolve later.** A refused host causes no DNS query, so a refused request cannot carry data out in a domain name either.

## Gateway

The gateway is part of the service and does one thing: it maps a request to "which resource of which system, read or write" and asks policy whether that is allowed. It does not decide who should have access. Its code contains no platform names; the differences between platforms are all in the access configuration ([D-54](../decisions/permissions.md)).

### Decisions

| Target | Rule |
|---|---|
| Connected systems | The resource is registered, the method, address and parameters are listed in the configuration, and this turn has access |
| Public websites | Read-only, without credentials, public domains only. Groups that can read sensitive resources only reach the built-in public development sites ([D-60](../decisions/permissions.md)) |
| Services on this machine | A few fixed addresses, with a one-time tag added |
| Internal addresses, bare IPs, other ports | Refused until an admin connects them |
| Cloud metadata addresses | Always refused, and cannot be connected |

- **List what is allowed, not what is forbidden.** Opening a wide range and then excluding parts of it always misses something: in a trial, 15 of 33 altered addresses got through. With only allowed addresses listed, all 35 attacks were refused and all 6 normal requests passed.
- **Do not guess what an ambiguous address means.** Double encoding, `..`, empty segments, backslashes, semicolons and repeated parameters are refused. The gateway and the upstream may understand the same address differently, and that difference is a common way around a check.
- **Attack it while connecting it.** When an admin connects a system, `probe.ts` rewrites every address in the configuration in different ways, tries to reach other resources, and looks for dangerous endpoints that were opened. If the credential underneath is a superuser's, one attack that gets through is enough to prevent connecting ([D-57](../decisions/permissions.md)). Code platforms cannot be connected with a superuser account at all.

### Credentials

- **Only in the headers, never in the body** (INV-11). The replacement built into the sandbox component also puts the real value into request bodies: an agent would only have to write the placeholder into an issue to publish the credential. It is therefore not used, and nothing starts if it appears in the configuration.
- **As narrow as possible.** With a GitHub App, credentials are issued as needed and expire after an hour. Those for git and the REST API only cover reading or writing one repository. Even if the gateway decided wrongly, GitHub would refuse as well. Fixed tokens cannot be narrowed, so the endpoints they may be used for are listed one by one.
- **Only listed headers stay.** Every platform has headers such as "act as this user" or "override the method". They cannot all be listed, so only a few common kinds are kept.
- **No credentials over plain HTTP.**

The address of a GraphQL request does not show which repository it is about. GraphQL is therefore only open on platforms that can issue credentials as needed: the scope is exactly the access of this turn, and the platform refuses anything beyond it.

### Services on this machine

The model relay, server-side tools and local projects are also used by programs in the sandbox, but they are on this machine, with the model key or real data behind them. Listening on a local address alone would not stop other processes on the machine from using them.

They therefore accept only a **one-time tag** added by the gateway. When it allows a request, the gateway removes any header of that name sent by the client and adds a new tag. The tag stands for the session and requester given by the runner's channel, and expires after one use or two minutes. The relay adds the model key and records usage by the tag, not by the transcript, which the agent can change (INV-05).

Some operations cannot be judged at the network layer, such as a database query. They go through [server-side tools](../modules/tools.md): each call runs in another sandbox of its own, with only the credentials and addresses an admin confirmed, and writing is approved for the exact parameters (INV-17).

### Refusals and audit

A refusal is more than a 403. The agent learns the reason, for example which access is missing and whether an approval was requested, so it can explain this to the requester instead of trying again and again. The hooks only pass on the reason; if they fail, requests are still blocked.

Every decision of the gateway is written to `egress_log`: session, turn, requester, method, host, path, result, reason, name of the credential and approval request. Neither the values of credentials nor query parameters are recorded. Connections the proxy refuses by itself, such as tunnels it cannot look into, do not reach the gateway and are not in there.

## Other ways to run

- **Mac and Windows**: the service and the sandbox run in a dedicated Linux virtual machine. The design is the same, with one more boundary around it. The virtual machine mounts no directory of the computer. The service has its own account, and a firewall keeps that account from reaching the computer, except for name resolution and the ports of the proxies it needs. The program outside starts the virtual machine and forwards ports, and does not trust the service inside. See [host](../modules/host.md).
- **Direct mode**: there is no sandbox and there are no approvals. The agent uses the same system account as the service and can read credentials and change records. The gateway adds credentials and blocks nothing. Threads merely use directories of their own, without enforced isolation. **Neither of the two guarantees holds.** It is only for one person or a small team with full trust. See [direct mode](../guides/direct.en.md) and [working directory and isolation](../guides/platforms.en.md#working-directory-and-isolation).
- **Members' computers**: on such a computer, the agent can do whatever its owner can, and only runs the owner's tasks. The team's credentials stay with the service. See [computers](../modules/computers.md).

Which rules hold in which case is defined in the [scope of the invariants](invariants.en.md#scope).

## Main trade-offs

| Question | Common approach | Approach here | Reason and cost |
|---|---|---|---|
| How to restrict the agent | Confirm each command, or filter by command name | Put the whole process in a sandbox and judge only requests | A command can be written in countless ways, but requests have one way out. The cost is relying on the sandbox features of Linux |
| Where credentials are | Give them to the agent in environment variables | Add them to the headers outside the sandbox | The agent cannot leak what it does not have. The cost is that HTTPS has to be opened, so clients with mutual TLS or pinned certificates do not work |
| How to know who it is | Send a session identifier with the request | One process and one channel per turn | There is no field to forge. The cost is memory and startup time |
| How to write rules | List what is forbidden | List only what is allowed, and attack it while connecting | A missing entry means something does not work, not that it can be bypassed. The cost is writing a configuration before a new system can be used |
| What is approved | One command | Write access of one person to one resource for one turn | A push often takes several requests, and approving each has no use. The cost is that the turn can write more than once |
| Whether to inspect content | Scan request bodies for sensitive data | Do not look at bodies | Encoding the data is enough to get past a scan, and scanning breaks streaming. The cost is in the last section |

## How it is tested

Every invariant has at least one test that names its number, which CI checks. When a rule or the logic behind a decision changes, it is broken on purpose once to confirm that a test fails.

| What is tested | Test |
|---|---|
| Altered addresses, dangerous endpoints and forged headers are all refused, and normal use passes | [`attack.test.ts`](../../src/gateway/attack.test.ts) |
| The automatic attacks while connecting find a configuration that is too wide | [`probe.test.ts`](../../src/gateway/probe.test.ts) |
| Real clients in a real sandbox find no credentials, cannot get around the proxy, and are never mistaken for another session | [`egress-gateway.test.ts`](../../test/scenarios/egress-gateway.test.ts) |
| Groups and threads cannot read each other's directories, transcripts and processes | [`isolation.test.ts`](../../test/scenarios/isolation.test.ts) |
| The relay accepts only one-time tags, not forged or used ones | [`relay.test.ts`](../../src/gateway/relay.test.ts) |
| An approval only covers that turn of the person who asked | [`approval.test.ts`](../../test/scenarios/approval.test.ts) |
| Internal, local and cloud metadata addresses cannot be connected to | [`address-guard.test.ts`](../../src/executor/address-guard.test.ts) |
| No processes are left after the service is killed | [`sandbox-basics.test.ts`](../../test/scenarios/sandbox-basics.test.ts) |

You can run them on a Linux machine that meets the [requirements for development](../../README.md#development), without internet access or keys:

```bash
npm test -- src/gateway/{attack,probe,relay}.test.ts src/executor/address-guard.test.ts \
  test/scenarios/{egress-gateway,isolation,approval,sandbox-basics}.test.ts
```

These tests use a simulated model and code platform. Not verified: Git LFS, a real GitLab, and GitHub Enterprise.

## Accepted risks

The following risks remain. Make sure you can accept them before you deploy:

- **Allowed requests can carry content out.** The agent can read public websites, so an injection can make it encode what it has read into an address. Sites that fetch content on request can act as relays. Groups that can read sensitive resources reach fewer sites, but this does not guarantee that nothing gets out.
- **The model provider sees the conversation.** Conversations and web search terms are sent to it.
- **The gateway does not look at request bodies.** For a write that is allowed, branch protection and reviews on the code platform have to control what is written.
- **People in one thread share a working directory.** Someone can deliberately leave a program there that runs during the task of a later person with more access. The admin console lists the earlier requesters. Do not let members you do not fully trust share a thread with people who have write access.
- **An upstream may echo credentials.** If a connected system returns the authentication header in its response, the agent can read it. Check this when connecting a system.
- **Whoever takes over the machine has every credential.** Credentials are not encrypted and are protected by file permissions only, because the service has to restart unattended. Use a dedicated account with little access for each system.
- **Threads without the shared environment use the system of this machine.** It is on by default, except for threads started before the first build finished, or when the system does not allow building it or it was turned off. The agent can then read what the account of the service can read in system directories such as `/etc` and `/usr`; other directories stay hidden. Run `team-harness doctor` to confirm that the shared environment has been built, and do not keep sensitive files in system directories. See [environments](../guides/platforms.en.md).
- **It relies on the kernel and the sandbox component.** A vulnerability in either can break the isolation. sandbox-runtime is still in beta, so its version is pinned, and all sandbox tests run again before an upgrade.

If you find a way to break these guarantees, report it privately as described in [SECURITY.md](../../SECURITY.md).

<!-- English version of docs/architecture/security.md at 4d51754e3316 -->
